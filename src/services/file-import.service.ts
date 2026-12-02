import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rm, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { ILoggerFactory } from "@/handlers/logger-factory";
import { LoggerService } from "@/handlers/logger";
import { FileStorageService } from "@/services/file-storage.service";
import { FileAnalysisService } from "@/services/file-analysis.service";
import { AppConstants } from "@/server.constants";
import { getMediaPath } from "@/utils/fs.utils";

export interface FileImportResult {
  fileStorageId: string;
  fileName: string;
  fileSize: number;
  fileHash: string;
  metadata: any;
  thumbnailCount: number;
}

/**
 * Imports a file from disk into file storage: uniqueness check, hash, analysis, storage, thumbnails and metadata.
 * Shared by the HTTP upload endpoint and the hot folder task.
 *
 * The source file is never modified, moved or deleted: its lifecycle belongs to the caller.
 * A staging copy is made inside the media folder, so the final move into storage never crosses
 * filesystems (e.g. a separate Docker volume) and the analyzer gets the correct file extension.
 */
export class FileImportService {
  private readonly logger: LoggerService;

  constructor(
    loggerFactory: ILoggerFactory,
    private readonly fileStorageService: FileStorageService,
    private readonly fileAnalysisService: FileAnalysisService,
  ) {
    this.logger = loggerFactory(FileImportService.name);
  }

  async importFile(sourcePath: string, originalName: string): Promise<FileImportResult> {
    await this.fileStorageService.validateUniqueFilename(originalName);

    const { size: fileSize } = await stat(sourcePath);
    const stagingDir = join(getMediaPath(), AppConstants.defaultFileUploadsStorage);
    await mkdir(stagingDir, { recursive: true });
    const stagingPath = join(stagingDir, `${randomUUID()}${extname(originalName)}`);

    try {
      await copyFile(sourcePath, stagingPath);

      const fileHash = await this.fileStorageService.calculateFileHash(stagingPath);
      this.logger.log(`Analyzing ${originalName}`);
      const { metadata, thumbnails } = await this.fileAnalysisService.analyzeFile(stagingPath);

      // Moves the staging copy into storage
      const fileStorageId = await this.fileStorageService.saveFile(
        { originalname: originalName, path: stagingPath },
        fileHash,
      );
      this.logger.log(`Saved ${originalName} as ${fileStorageId}`);

      const thumbnailMetadata =
        thumbnails.length > 0 ? await this.fileStorageService.saveThumbnails(fileStorageId, thumbnails) : [];

      await this.fileStorageService.saveMetadata(fileStorageId, metadata, fileHash, originalName, thumbnailMetadata);

      return {
        fileStorageId,
        fileName: originalName,
        fileSize,
        fileHash,
        metadata,
        thumbnailCount: thumbnails.length,
      };
    } finally {
      // Only present if the pipeline failed before saveFile moved it
      await rm(stagingPath, { force: true });
    }
  }
}
