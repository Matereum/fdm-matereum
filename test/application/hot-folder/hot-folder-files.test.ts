import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moveToErrors, moveToImported, uniqueTargetPath } from "@/services/hot-folder/hot-folder-files";
import { HotFolderEntry } from "@/services/hot-folder/hot-folder-scanner";

describe("hot folder file moves", () => {
  let root: string;
  const now = new Date("2026-12-02T10:21:55.123Z");

  const createEntry = (relativeDir: string, fileName: string, content = "G28\n"): HotFolderEntry => {
    mkdirSync(join(root, relativeDir), { recursive: true });
    const absolutePath = join(root, relativeDir, fileName);
    writeFileSync(absolutePath, content);
    return { absolutePath, relativeDir, fileName, size: content.length, mtimeMs: 0 };
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "hotfolder-files-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("moves a failed file to _errori/ with a .txt explaining the reason", async () => {
    const entry = createEntry("", "part.gcode");

    const target = await moveToErrors(root, entry, "File is not valid", now);

    expect(target).toBe(join(root, "_errori", "part.gcode"));
    expect(existsSync(entry.absolutePath)).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("G28\n");
    const report = readFileSync(`${target}.txt`, "utf8");
    expect(report).toContain("File: part.gcode");
    expect(report).toContain("Subfolder: (root)");
    expect(report).toContain("Date: 2026-12-02T10:21:55.123Z");
    expect(report).toContain("Reason: File is not valid");
  });

  it("keeps the subfolder inside _errori/", async () => {
    const entry = createEntry("commessa-7", "part.gcode");

    const target = await moveToErrors(root, entry, "boom", now);

    expect(target).toBe(join(root, "_errori", "commessa-7", "part.gcode"));
    expect(readFileSync(`${target}.txt`, "utf8")).toContain("Subfolder: commessa-7");
  });

  it("does not overwrite a previous error with the same name", async () => {
    await moveToErrors(root, createEntry("", "part.gcode", "first"), "first failure", now);
    const second = await moveToErrors(root, createEntry("", "part.gcode", "second"), "second failure", now);

    expect(second).toBe(join(root, "_errori", "part__20261202-102155.gcode"));
    expect(readFileSync(join(root, "_errori", "part.gcode"), "utf8")).toBe("first");
    expect(readFileSync(join(root, "_errori", "part.gcode.txt"), "utf8")).toContain("first failure");
    expect(readFileSync(second, "utf8")).toBe("second");
    expect(readFileSync(`${second}.txt`, "utf8")).toContain("second failure");
  });

  it("moves an imported file to _importati/ keeping the subfolder", async () => {
    const entry = createEntry("commessa-7", "part.3mf");

    const target = await moveToImported(root, entry, now);

    expect(target).toBe(join(root, "_importati", "commessa-7", "part.3mf"));
    expect(existsSync(entry.absolutePath)).toBe(false);
    expect(existsSync(target)).toBe(true);
  });

  it("adds a counter when the timestamped name is taken too", () => {
    const dir = join(root, "target");
    mkdirSync(dir);
    writeFileSync(join(dir, "part.gcode"), "");
    writeFileSync(join(dir, "part__20261202-102155.gcode"), "");

    expect(uniqueTargetPath(dir, "part.gcode", now)).toBe(join(dir, "part__20261202-102155_2.gcode"));
  });
});
