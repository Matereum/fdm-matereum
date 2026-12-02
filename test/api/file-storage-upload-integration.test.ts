import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestApp } from "../test-server";
import { DITokens } from "@/container.tokens";
import { FileStorageService } from "@/services/file-storage.service";
import { AppConstants } from "@/server.constants";
import { getMediaPath } from "@/utils/fs.utils";
import TestAgent from "supertest/lib/agent";
import { Test } from "supertest";

/**
 * Upload through the real pipeline (FileImportService + FileStorageService), without mocks.
 * The controller tests in file-storage-controller.test.ts mock storage, this one checks the files on disk.
 */
describe("FileStorageController upload integration", () => {
  const uploadRoute = AppConstants.apiRoute + "/file-storage/upload";
  let request: TestAgent<Test>;
  let fileStorageService: FileStorageService;
  let createdIds: string[];

  // Unique content, so leftovers can be recognized in the uploads folder shared with parallel tests
  const uniqueGcode = (tag: string) => `; ${tag}-${Date.now()}-${Math.random()}\nG28\nG1 X10 Y10\n`;

  const leftoversContaining = (content: string) => {
    const uploads = join(getMediaPath(), AppConstants.defaultFileUploadsStorage);
    if (!existsSync(uploads)) return [];
    return readdirSync(uploads, { withFileTypes: true })
      .filter((d) => d.isFile())
      .filter((d) => {
        try {
          return readFileSync(join(uploads, d.name), "utf8") === content;
        } catch {
          return false;
        }
      })
      .map((d) => d.name);
  };

  beforeAll(async () => {
    const app = await setupTestApp(false);
    request = app.request;
    fileStorageService = app.container.resolve<FileStorageService>(DITokens.fileStorageService);
    await fileStorageService.ensureStorageDirectories();
  });

  beforeEach(() => {
    createdIds = [];
  });

  afterEach(async () => {
    for (const id of createdIds) {
      await fileStorageService.deleteFile(id);
    }
  });

  it("stores the file and its metadata and leaves no temporary files behind", async () => {
    const name = `upload-integration-${Date.now()}.gcode`;
    const content = uniqueGcode("upload");

    const res = await request.post(uploadRoute).attach("file", Buffer.from(content), name);

    expect(res.status).toBe(200);
    createdIds.push(res.body.fileStorageId);
    expect(res.body).toMatchObject({
      message: "File uploaded successfully",
      fileName: name,
      fileSize: Buffer.byteLength(content),
      thumbnailCount: 0,
    });
    expect(res.body.metadata.fileFormat).toBe("gcode");

    expect(await fileStorageService.fileExists(res.body.fileStorageId)).toBe(true);
    const stored = await fileStorageService.getFile(res.body.fileStorageId);
    expect(stored.toString()).toBe(content);
    const metadata = await fileStorageService.loadMetadata(res.body.fileStorageId);
    expect(metadata._originalFileName).toBe(name);
    expect(metadata._fileHash).toBe(res.body.fileHash);

    expect(leftoversContaining(content)).toEqual([]);
  });

  it("rejects a duplicate name with 409 and leaves no temporary files behind", async () => {
    const name = `upload-integration-dup-${Date.now()}.gcode`;
    const first = await request.post(uploadRoute).attach("file", Buffer.from(uniqueGcode("first")), name);
    createdIds.push(first.body.fileStorageId);
    const duplicateContent = uniqueGcode("duplicate");

    const second = await request.post(uploadRoute).attach("file", Buffer.from(duplicateContent), name);

    expect(second.status).toBe(409);
    expect(leftoversContaining(duplicateContent)).toEqual([]);
  });
});
