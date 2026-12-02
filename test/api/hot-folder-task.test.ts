import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestApp } from "../test-server";
import { DITokens } from "@/container.tokens";
import { ConfigService } from "@/services/core/config.service";
import { FileImportService } from "@/services/file-import.service";
import { FileStorageService } from "@/services/file-storage.service";
import type { ILoggerFactory } from "@/handlers/logger-factory";
import { HotFolderTask } from "@/tasks/hot-folder.task";

describe(HotFolderTask.name, () => {
  const SETTLE_MS = 15_000;
  let loggerFactory: ILoggerFactory;
  let fileStorageService: FileStorageService;
  let fileImportService: FileImportService;
  let root: string;
  let createdNames: string[];
  let t: number;

  const createTask = (env: Record<string, string> = {}) => {
    const values: Record<string, string> = {
      HOT_FOLDER_ENABLED: "true",
      HOT_FOLDER_PATH: root,
      HOT_FOLDER_SETTLE_SECONDS: String(SETTLE_MS / 1000),
      ...env,
    };
    const configService = { get: (key: string, defaultValue?: any) => values[key] ?? defaultValue } as ConfigService;
    return new HotFolderTask(loggerFactory, configService, fileImportService, fileStorageService);
  };

  // Unique per test run, so stored files never clash with other tests
  const uniqueName = (name: string) => {
    const unique = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}-${name}`;
    createdNames.push(unique);
    return unique;
  };

  const writeHotFile = (relativeDir: string, fileName: string, content: string) => {
    mkdirSync(join(root, relativeDir), { recursive: true });
    writeFileSync(join(root, relativeDir, fileName), content);
    return join(root, relativeDir, fileName);
  };

  /** First scan sees the files, second scan (after the settle time) processes them */
  const scanUntilSettled = async (task: HotFolderTask) => {
    await task.scanOnce((t += 1));
    await task.scanOnce((t += SETTLE_MS));
  };

  beforeAll(async () => {
    const { container } = await setupTestApp(false);
    loggerFactory = container.resolve<ILoggerFactory>(DITokens.loggerFactory);
    fileStorageService = container.resolve<FileStorageService>(DITokens.fileStorageService);
    fileImportService = container.resolve<FileImportService>(DITokens.fileImportService);
    await fileStorageService.ensureStorageDirectories();
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "hotfolder-task-"));
    createdNames = [];
    t = 1_000_000;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
    for (const name of createdNames) {
      const stored = await fileStorageService.findDuplicateByOriginalFileName(name);
      if (stored) await fileStorageService.deleteFile(stored.fileStorageId);
    }
  });

  it("imports a stable file like an upload and deletes it from the hot folder", async () => {
    const name = uniqueName("part.gcode");
    const path = writeHotFile("commessa-1", name, "G28\nG1 X10 Y10\n");
    const task = createTask();

    await task.scanOnce((t += 1));
    expect(existsSync(path)).toBe(true);
    await task.scanOnce((t += SETTLE_MS));

    expect(existsSync(path)).toBe(false);
    const stored = await fileStorageService.findDuplicateByOriginalFileName(name);
    expect(stored).not.toBeNull();
    expect(await fileStorageService.fileExists(stored!.fileStorageId)).toBe(true);
    expect(stored!.metadata._fileHash).toBe(await hashOf("G28\nG1 X10 Y10\n"));
  });

  it("does not import a file that is still being written", async () => {
    const name = uniqueName("part.gcode");
    const path = writeHotFile("", name, "G28\n");
    const importSpy = vi.spyOn(fileImportService, "importFile");
    const task = createTask();

    await task.scanOnce((t += 1));
    appendFileSync(path, "G1 X10\n");
    await task.scanOnce((t += SETTLE_MS));
    expect(importSpy).not.toHaveBeenCalled();
    expect(existsSync(path)).toBe(true);

    await task.scanOnce((t += SETTLE_MS));
    expect(importSpy).toHaveBeenCalledOnce();
    expect(existsSync(path)).toBe(false);
  });

  it("ignores Syncthing temp files and unsupported extensions", async () => {
    const tempFiles = [".syncthing.part.gcode.tmp", "~syncthing~part.gcode.tmp", "notes.txt"];
    tempFiles.forEach((f) => writeHotFile("", f, "G28\n"));
    const importSpy = vi.spyOn(fileImportService, "importFile");
    const task = createTask();

    await scanUntilSettled(task);
    await task.scanOnce((t += SETTLE_MS));

    expect(importSpy).not.toHaveBeenCalled();
    tempFiles.forEach((f) => expect(existsSync(join(root, f))).toBe(true));
  });

  it("moves the file to _importati/ when configured", async () => {
    const name = uniqueName("plate.gcode");
    writeHotFile("commessa-2", name, "G28\n");
    const task = createTask({ HOT_FOLDER_AFTER_IMPORT: "move" });

    await scanUntilSettled(task);

    expect(existsSync(join(root, "commessa-2", name))).toBe(false);
    expect(existsSync(join(root, "_importati", "commessa-2", name))).toBe(true);
    expect(await fileStorageService.findDuplicateByOriginalFileName(name)).not.toBeNull();
  });

  it("removes a file with the same name and hash as a stored file without importing it again", async () => {
    const name = uniqueName("part.gcode");
    const task = createTask();
    writeHotFile("", name, "G28\n");
    await scanUntilSettled(task);
    const original = await fileStorageService.findDuplicateByOriginalFileName(name);

    const importSpy = vi.spyOn(fileImportService, "importFile");
    const path = writeHotFile("commessa-3", name, "G28\n");
    await scanUntilSettled(task);

    expect(importSpy).not.toHaveBeenCalled();
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(root, "_errori"))).toBe(false);
    expect((await fileStorageService.findDuplicateByOriginalFileName(name))!.fileStorageId).toBe(
      original!.fileStorageId,
    );
  });

  it("moves a file with the same name but a different hash to _errori/ with the reason", async () => {
    const name = uniqueName("part.gcode");
    const task = createTask();
    writeHotFile("", name, "G28\n");
    await scanUntilSettled(task);
    const original = await fileStorageService.findDuplicateByOriginalFileName(name);

    writeHotFile("commessa-4", name, "G28\nDIFFERENT\n");
    await scanUntilSettled(task);

    const errorPath = join(root, "_errori", "commessa-4", name);
    expect(readFileSync(errorPath, "utf8")).toBe("G28\nDIFFERENT\n");
    const report = readFileSync(`${errorPath}.txt`, "utf8");
    expect(report).toContain(`A different file named "${name}" already exists`);
    expect(report).toContain(original!.fileStorageId);
    // The stored file is left untouched
    expect(await fileStorageService.fileExists(original!.fileStorageId)).toBe(true);
  });

  it("moves a file that fails to import to _errori/ and keeps processing the others", async () => {
    const failing = uniqueName("broken.gcode");
    const good = uniqueName("good.gcode");
    writeHotFile("", failing, "G28\n");
    writeHotFile("", good, "G28\n");
    const realImport = fileImportService.importFile.bind(fileImportService);
    vi.spyOn(fileImportService, "importFile").mockImplementation(async (path, name) => {
      if (name === failing) throw new Error("File is not valid");
      return realImport(path, name);
    });
    const task = createTask();

    await scanUntilSettled(task);

    expect(readFileSync(join(root, "_errori", `${failing}.txt`), "utf8")).toContain("Reason: File is not valid");
    expect(existsSync(join(root, failing))).toBe(false);
    expect(existsSync(join(root, good))).toBe(false);
    expect(await fileStorageService.findDuplicateByOriginalFileName(good)).not.toBeNull();
  });

  it("does not retry a file that can be neither imported nor moved until it changes", async () => {
    const name = uniqueName("stuck.gcode");
    const path = writeHotFile("", name, "G28\n");
    // A regular file named _errori makes the move to the errors folder fail
    writeFileSync(join(root, "_errori"), "");
    const importSpy = vi.spyOn(fileImportService, "importFile").mockRejectedValue(new Error("File is not valid"));
    const task = createTask();

    await scanUntilSettled(task);
    await task.scanOnce((t += SETTLE_MS));
    await task.scanOnce((t += SETTLE_MS));
    expect(importSpy).toHaveBeenCalledOnce();
    expect(existsSync(path)).toBe(true);

    appendFileSync(path, "G1 X1\n");
    await scanUntilSettled(task);
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it("does nothing when disabled", async () => {
    writeHotFile("", uniqueName("part.gcode"), "G28\n");
    const task = createTask({ HOT_FOLDER_ENABLED: "false" });
    const scanSpy = vi.spyOn(task, "scanOnce");

    await task.run();

    expect(scanSpy).not.toHaveBeenCalled();
  });

  it("scans at most once per poll interval", async () => {
    const task = createTask({ HOT_FOLDER_POLL_INTERVAL_SECONDS: "60" });
    const scanSpy = vi.spyOn(task, "scanOnce");

    await task.run();
    await task.run();

    expect(scanSpy).toHaveBeenCalledOnce();
  });

  const hashOf = async (content: string) => {
    const path = join(root, "hash-probe.bin");
    writeFileSync(path, content);
    const hash = await fileStorageService.calculateFileHash(path);
    rmSync(path);
    return hash;
  };
});
