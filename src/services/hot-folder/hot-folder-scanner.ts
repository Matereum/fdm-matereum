import { readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";

export const HOT_FOLDER_IMPORTED_DIR = "_importati";
export const HOT_FOLDER_ERRORS_DIR = "_errori";
export const HOT_FOLDER_ACCEPTED_EXTENSIONS = [".gcode", ".3mf", ".bgcode"];

export interface HotFolderEntry {
  absolutePath: string;
  // Path of the containing folder relative to the hot folder root, "" for the root itself
  relativeDir: string;
  fileName: string;
  size: number;
  mtimeMs: number;
}

/**
 * Hidden folders (.stfolder, .stversions, ...) and the folders the hot folder writes to are never scanned
 */
export function isIgnoredDirectory(name: string): boolean {
  return name.startsWith(".") || name === HOT_FOLDER_IMPORTED_DIR || name === HOT_FOLDER_ERRORS_DIR;
}

/**
 * Only accepted print files are candidates. Hidden files cover Syncthing's ".syncthing.<name>.tmp" temp files,
 * "~syncthing~<name>.tmp" is the Windows variant.
 */
export function isCandidateFile(name: string): boolean {
  if (name.startsWith(".") || name.startsWith("~syncthing~")) return false;
  return HOT_FOLDER_ACCEPTED_EXTENSIONS.includes(extname(name).toLowerCase());
}

/**
 * Recursively lists candidate files. Entries that vanish or cannot be read during the scan are skipped.
 */
export async function scanHotFolder(rootPath: string, relativeDir = ""): Promise<HotFolderEntry[]> {
  const dirPath = join(rootPath, relativeDir);
  const entries: HotFolderEntry[] = [];

  let dirents;
  try {
    dirents = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return entries;
  }

  for (const dirent of dirents) {
    if (dirent.isDirectory()) {
      if (!isIgnoredDirectory(dirent.name)) {
        entries.push(...(await scanHotFolder(rootPath, join(relativeDir, dirent.name))));
      }
      continue;
    }

    if (!dirent.isFile() || !isCandidateFile(dirent.name)) continue;

    const absolutePath = join(dirPath, dirent.name);
    try {
      const stats = await stat(absolutePath);
      entries.push({ absolutePath, relativeDir, fileName: dirent.name, size: stats.size, mtimeMs: stats.mtimeMs });
    } catch {
      // Removed or renamed between readdir and stat
    }
  }

  return entries;
}

export type StabilityStatus = "new" | "changed" | "waiting" | "ready";

/**
 * Tracks size and mtime of files across scans. A file is ready once it is non-empty and its size and mtime
 * have not changed for at least settleMs. State lives in memory only: after a restart the wait starts over.
 */
export class StabilityTracker {
  private readonly observations = new Map<string, { size: number; mtimeMs: number; stableSince: number }>();

  constructor(private readonly settleMs: number) {}

  /**
   * Feeds the result of one scan. Files missing from the scan are forgotten.
   */
  update(entries: HotFolderEntry[], now: number): Array<{ entry: HotFolderEntry; status: StabilityStatus }> {
    const seen = new Set(entries.map((e) => e.absolutePath));
    for (const path of this.observations.keys()) {
      if (!seen.has(path)) this.observations.delete(path);
    }

    return entries.map((entry) => {
      const previous = this.observations.get(entry.absolutePath);

      if (!previous) {
        this.observations.set(entry.absolutePath, { size: entry.size, mtimeMs: entry.mtimeMs, stableSince: now });
        return { entry, status: this.isSettled(entry, now, now) ? "ready" : "new" };
      }

      if (previous.size !== entry.size || previous.mtimeMs !== entry.mtimeMs) {
        this.observations.set(entry.absolutePath, { size: entry.size, mtimeMs: entry.mtimeMs, stableSince: now });
        return { entry, status: "changed" };
      }

      return { entry, status: this.isSettled(entry, previous.stableSince, now) ? "ready" : "waiting" };
    });
  }

  forget(absolutePath: string) {
    this.observations.delete(absolutePath);
  }

  private isSettled(entry: HotFolderEntry, stableSince: number, now: number) {
    return entry.size > 0 && now - stableSince >= this.settleMs;
  }
}
