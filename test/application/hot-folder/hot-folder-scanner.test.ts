import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HotFolderEntry,
  isCandidateFile,
  isIgnoredDirectory,
  scanHotFolder,
  StabilityTracker,
} from "@/services/hot-folder/hot-folder-scanner";

const entry = (overrides: Partial<HotFolderEntry> = {}): HotFolderEntry => ({
  absolutePath: "/hot/part.gcode",
  relativeDir: "",
  fileName: "part.gcode",
  size: 100,
  mtimeMs: 1000,
  ...overrides,
});

describe("hot folder file filters", () => {
  it.each(["part.gcode", "part.GCODE", "plate.3mf", "plate.gcode.3mf", "part.bgcode", "with space.gcode"])(
    "accepts %s",
    (name) => {
      expect(isCandidateFile(name)).toBe(true);
    },
  );

  it.each([
    ".syncthing.part.gcode.tmp",
    "~syncthing~part.gcode.tmp",
    "~syncthing~part.gcode",
    ".hidden.gcode",
    "part.gcode.tmp",
    "part.gcode.part",
    "notes.txt",
    "part.stl",
    "part",
  ])("ignores %s", (name) => {
    expect(isCandidateFile(name)).toBe(false);
  });

  it.each([".stfolder", ".stversions", "_importati", "_errori"])("does not scan directory %s", (name) => {
    expect(isIgnoredDirectory(name)).toBe(true);
  });

  it("scans regular subfolders", () => {
    expect(isIgnoredDirectory("commessa-42")).toBe(false);
  });
});

describe("scanHotFolder", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "hotfolder-scan-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("lists candidate files recursively with their subfolder, skipping temp files and ignored folders", async () => {
    writeFileSync(join(root, "root.gcode"), "G28\n");
    writeFileSync(join(root, ".syncthing.root2.gcode.tmp"), "G28\n");
    writeFileSync(join(root, "~syncthing~root3.gcode.tmp"), "G28\n");
    writeFileSync(join(root, "readme.txt"), "x");
    mkdirSync(join(root, "commessa-1", "nested"), { recursive: true });
    writeFileSync(join(root, "commessa-1", "a.3mf"), "x");
    writeFileSync(join(root, "commessa-1", "nested", "b.bgcode"), "x");
    for (const ignored of ["_errori", "_importati", ".stversions"]) {
      mkdirSync(join(root, ignored));
      writeFileSync(join(root, ignored, "skip.gcode"), "x");
    }

    const entries = await scanHotFolder(root);
    const found = entries.map((e) => [e.relativeDir.replaceAll("\\", "/"), e.fileName]).sort();

    expect(found).toEqual([
      ["", "root.gcode"],
      ["commessa-1", "a.3mf"],
      ["commessa-1/nested", "b.bgcode"],
    ]);
    const rootEntry = entries.find((e) => e.fileName === "root.gcode")!;
    expect(rootEntry.size).toBe(4);
    expect(rootEntry.absolutePath).toBe(join(root, "root.gcode"));
  });

  it("returns nothing for a missing folder", async () => {
    expect(await scanHotFolder(join(root, "does-not-exist"))).toEqual([]);
  });
});

describe("StabilityTracker", () => {
  const settleMs = 15_000;

  it("marks a file ready only after size and mtime are unchanged for the settle time", () => {
    const tracker = new StabilityTracker(settleMs);

    expect(tracker.update([entry()], 0)[0].status).toBe("new");
    expect(tracker.update([entry()], 10_000)[0].status).toBe("waiting");
    expect(tracker.update([entry()], 14_999)[0].status).toBe("waiting");
    expect(tracker.update([entry()], 15_000)[0].status).toBe("ready");
  });

  it("restarts the wait when a file is still being written", () => {
    const tracker = new StabilityTracker(settleMs);

    tracker.update([entry({ size: 100 })], 0);
    expect(tracker.update([entry({ size: 200, mtimeMs: 2000 })], 10_000)[0].status).toBe("changed");
    expect(tracker.update([entry({ size: 200, mtimeMs: 2000 })], 20_000)[0].status).toBe("waiting");
    expect(tracker.update([entry({ size: 200, mtimeMs: 2000 })], 25_000)[0].status).toBe("ready");
  });

  it("restarts the wait when only the mtime changes", () => {
    const tracker = new StabilityTracker(settleMs);

    tracker.update([entry({ mtimeMs: 1000 })], 0);
    expect(tracker.update([entry({ mtimeMs: 1500 })], 15_000)[0].status).toBe("changed");
    expect(tracker.update([entry({ mtimeMs: 1500 })], 29_999)[0].status).toBe("waiting");
  });

  it("never marks an empty file ready", () => {
    const tracker = new StabilityTracker(settleMs);

    tracker.update([entry({ size: 0 })], 0);
    expect(tracker.update([entry({ size: 0 })], 60_000)[0].status).toBe("waiting");
  });

  it("forgets files that disappeared, so a reappearing file waits again", () => {
    const tracker = new StabilityTracker(settleMs);

    tracker.update([entry()], 0);
    tracker.update([], 10_000);
    expect(tracker.update([entry()], 16_000)[0].status).toBe("new");
    expect(tracker.update([entry()], 30_000)[0].status).toBe("waiting");
  });

  it("tracks each file independently", () => {
    const tracker = new StabilityTracker(settleMs);
    const stable = entry({ absolutePath: "/hot/a.gcode", fileName: "a.gcode" });
    const writing = entry({ absolutePath: "/hot/b.gcode", fileName: "b.gcode" });

    tracker.update([stable, writing], 0);
    const result = tracker.update([stable, { ...writing, size: 500 }], 15_000);

    expect(result.map((r) => r.status)).toEqual(["ready", "changed"]);
  });

  it("is ready on first sight when the settle time is zero", () => {
    const tracker = new StabilityTracker(0);
    expect(tracker.update([entry()], 0)[0].status).toBe("ready");
  });
});
