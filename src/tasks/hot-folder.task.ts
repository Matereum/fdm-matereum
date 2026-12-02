import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { LoggerService } from "@/handlers/logger";
import type { ILoggerFactory } from "@/handlers/logger-factory";
import { TaskService } from "@/services/interfaces/task.interfaces";
import { ConfigService } from "@/services/core/config.service";
import { FileImportService } from "@/services/file-import.service";
import { FileStorageService } from "@/services/file-storage.service";
import { HotFolderConfig, HotFolderEnv, loadHotFolderConfig } from "@/services/hot-folder/hot-folder.config";
import { HotFolderEntry, scanHotFolder, StabilityTracker } from "@/services/hot-folder/hot-folder-scanner";
import { moveToErrors, moveToImported } from "@/services/hot-folder/hot-folder-files";
import { errorSummary } from "@/utils/error.utils";

/**
 * Polls a folder (typically synced by Syncthing) and imports complete print files into file storage,
 * exactly like an HTTP upload. Polling is used on purpose instead of fs watchers: it is reliable on
 * Docker volumes and network/synced folders.
 *
 * Scheduled on a short fixed tick; the configured poll interval is enforced here.
 */
export class HotFolderTask implements TaskService {
  private readonly logger: LoggerService;
  readonly config: HotFolderConfig;
  private readonly tracker: StabilityTracker;

  private running = false;
  private lastScanAt = 0;
  private startupLogged = false;
  private missingFolderLogged = false;
  // Files that could not be imported nor moved away, keyed by path, valued by size:mtime.
  // They are skipped until they change, so the same file is never retried forever.
  private readonly stuckFiles = new Map<string, string>();

  constructor(
    loggerFactory: ILoggerFactory,
    configService: ConfigService,
    private readonly fileImportService: FileImportService,
    private readonly fileStorageService: FileStorageService,
  ) {
    this.logger = loggerFactory(HotFolderTask.name);
    const { config, warnings } = loadHotFolderConfig(configService);
    this.config = config;
    warnings.forEach((w) => this.logger.warn(w));
    this.tracker = new StabilityTracker(config.settleMs);
  }

  async run() {
    this.logStartupOnce();
    if (!this.config.enabled || !this.config.path || this.running) return;

    const now = Date.now();
    if (now - this.lastScanAt < this.config.pollIntervalMs) return;
    this.lastScanAt = now;

    this.running = true;
    try {
      await this.scanOnce(now);
    } catch (error) {
      this.logger.error(`Hot folder scan failed: ${errorSummary(error)}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * One scan of the hot folder. Exposed for tests, `now` can be injected.
   */
  async scanOnce(now = Date.now()) {
    const rootPath = this.config.path!;
    if (!existsSync(rootPath)) {
      if (!this.missingFolderLogged) {
        this.logger.error(`Hot folder "${rootPath}" does not exist, waiting for it to appear`);
        this.missingFolderLogged = true;
      }
      return;
    }
    if (this.missingFolderLogged) {
      this.logger.log(`Hot folder "${rootPath}" is now available`);
      this.missingFolderLogged = false;
    }

    const entries = (await scanHotFolder(rootPath)).filter((entry) => !this.isStuck(entry));

    for (const { entry, status } of this.tracker.update(entries, now)) {
      const label = this.label(entry);
      switch (status) {
        case "new":
          this.logger.log(`Found ${label}, waiting until it is stable for ${this.config.settleMs / 1000}s`);
          break;
        case "changed":
          this.logger.log(`Waiting for ${label}: still being written (size ${entry.size} bytes)`);
          break;
        case "ready":
          await this.processFile(rootPath, entry);
          this.tracker.forget(entry.absolutePath);
          break;
      }
    }
  }

  private async processFile(rootPath: string, entry: HotFolderEntry) {
    const label = this.label(entry);
    try {
      const existing = await this.fileStorageService.findDuplicateByOriginalFileName(entry.fileName);
      if (existing) {
        const incomingHash = await this.fileStorageService.calculateFileHash(entry.absolutePath);
        const existingHash =
          existing.metadata?._fileHash ??
          (await this.fileStorageService.calculateFileHash(
            this.fileStorageService.getFilePath(existing.fileStorageId),
          ));

        if (incomingHash !== existingHash) {
          throw new Error(
            `A different file named "${entry.fileName}" already exists in storage (ID: ${existing.fileStorageId}). Rename the file or delete the existing one.`,
          );
        }

        this.logger.log(`Already present ${label}: identical to stored file ${existing.fileStorageId}`);
      } else {
        this.logger.log(`Importing ${label}`);
        const result = await this.fileImportService.importFile(entry.absolutePath, entry.fileName);
        this.logger.log(`Imported ${label} as ${result.fileStorageId}`);
      }
    } catch (error) {
      await this.handleFailure(rootPath, entry, error);
      return;
    }

    await this.removeFromHotFolder(rootPath, entry);
  }

  private async removeFromHotFolder(rootPath: string, entry: HotFolderEntry) {
    const label = this.label(entry);
    try {
      if (this.config.afterImport === "move") {
        const target = await moveToImported(rootPath, entry);
        this.logger.log(`Moved ${label} to ${target}`);
      } else {
        await unlink(entry.absolutePath);
        this.logger.log(`Removed ${label} from hot folder`);
      }
    } catch (error) {
      this.markStuck(entry);
      this.logger.error(`Could not remove ${label} from hot folder, it will be ignored: ${errorSummary(error)}`);
    }
  }

  private async handleFailure(rootPath: string, entry: HotFolderEntry, error: unknown) {
    const label = this.label(entry);
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.error(`Import failed for ${label}: ${reason}`);
    try {
      const target = await moveToErrors(rootPath, entry, reason);
      this.logger.warn(`Moved ${label} to ${target}`);
    } catch (moveError) {
      this.markStuck(entry);
      this.logger.error(
        `Could not move ${label} to the errors folder, it will be ignored until it changes: ${errorSummary(moveError)}`,
      );
    }
  }

  private isStuck(entry: HotFolderEntry) {
    const signature = this.stuckFiles.get(entry.absolutePath);
    if (signature === undefined) return false;
    if (signature === `${entry.size}:${entry.mtimeMs}`) return true;
    this.stuckFiles.delete(entry.absolutePath);
    return false;
  }

  private markStuck(entry: HotFolderEntry) {
    this.stuckFiles.set(entry.absolutePath, `${entry.size}:${entry.mtimeMs}`);
  }

  private label(entry: HotFolderEntry) {
    return `"${entry.fileName}" (subfolder: ${entry.relativeDir || "<root>"})`;
  }

  private logStartupOnce() {
    if (this.startupLogged) return;
    this.startupLogged = true;

    if (!this.config.enabled) {
      this.logger.log(`Hot folder disabled (set ${HotFolderEnv.ENABLED}=true to enable)`);
    } else if (!this.config.path) {
      this.logger.error(`Hot folder enabled but ${HotFolderEnv.PATH} is not set, hot folder will not run`);
    } else {
      this.logger.log(
        `Hot folder enabled: path "${this.config.path}", poll every ${this.config.pollIntervalMs / 1000}s, settle ${this.config.settleMs / 1000}s, after import: ${this.config.afterImport}`,
      );
    }
  }
}
