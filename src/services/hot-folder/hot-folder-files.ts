import { copyFile, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { HOT_FOLDER_ERRORS_DIR, HOT_FOLDER_IMPORTED_DIR, HotFolderEntry } from "./hot-folder-scanner";

/**
 * Moves an imported file to <root>/_importati/<subfolder>/
 */
export async function moveToImported(rootPath: string, entry: HotFolderEntry, now = new Date()): Promise<string> {
  return moveInto(join(rootPath, HOT_FOLDER_IMPORTED_DIR, entry.relativeDir), entry, now);
}

/**
 * Moves a failed file to <root>/_errori/<subfolder>/ and writes "<file name>.txt" next to it with the reason
 */
export async function moveToErrors(
  rootPath: string,
  entry: HotFolderEntry,
  reason: string,
  now = new Date(),
): Promise<string> {
  const targetPath = await moveInto(join(rootPath, HOT_FOLDER_ERRORS_DIR, entry.relativeDir), entry, now);
  const report = [
    `File: ${entry.fileName}`,
    `Subfolder: ${entry.relativeDir || "(root)"}`,
    `Date: ${now.toISOString()}`,
    `Reason: ${reason}`,
    "",
  ].join("\n");
  await writeFile(`${targetPath}.txt`, report, "utf8");
  return targetPath;
}

/**
 * Picks a free name in targetDir: the original one, or one with a timestamp suffix when taken
 */
export function uniqueTargetPath(targetDir: string, fileName: string, now: Date): string {
  const plain = join(targetDir, fileName);
  if (!existsSync(plain)) return plain;

  const ext = extname(fileName);
  const base = fileName.slice(0, fileName.length - ext.length);
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").replace(/\..+$/, "");
  let candidate = join(targetDir, `${base}__${stamp}${ext}`);
  for (let i = 2; existsSync(candidate); i++) {
    candidate = join(targetDir, `${base}__${stamp}_${i}${ext}`);
  }
  return candidate;
}

async function moveInto(targetDir: string, entry: HotFolderEntry, now: Date): Promise<string> {
  await mkdir(targetDir, { recursive: true });
  const targetPath = uniqueTargetPath(targetDir, entry.fileName, now);
  try {
    await rename(entry.absolutePath, targetPath);
  } catch (error: any) {
    // A subfolder may be a separate mount: fall back to copy + delete
    if (error?.code !== "EXDEV") throw error;
    await copyFile(entry.absolutePath, targetPath);
    await unlink(entry.absolutePath);
  }
  return targetPath;
}
