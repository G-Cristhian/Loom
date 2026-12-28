import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StorageError } from "./storage-result.js";
import { detectImageType, IMAGE_EXTENSIONS, imageInputs } from "./sessions/session-images.js";

export function decodeImages(input: unknown) {
  return imageInputs(input).map((image) => {
    const bytes = Buffer.from(image.data, "base64");
    const type = detectImageType(bytes);
    if (!type || type !== image.type) throw new StorageError("invalid");
    return { ...image, type, bytes };
  });
}
export async function prepareImageDirectory(input: unknown): Promise<{ directory: string; paths: string[] }> {
  const images = decodeImages(input);
  const directory = await fs.mkdtemp(join(tmpdir(), "loom-images-"));
  try {
    await fs.chmod(directory, 0o700);
    const paths: string[] = [];
    for (const [index, image] of images.entries()) {
      const path = join(directory, `image-${index + 1}.${IMAGE_EXTENSIONS[image.type]}`);
      await fs.writeFile(path, image.bytes, { mode: 0o600, flag: "wx" });
      paths.push(path);
    }
    return { directory, paths };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw error;
  }
}

/** Retry abandoned image, guardrail and Claude scratch cleanup without holding up startup. */
export async function sweepSessionTempDirectories(directory = tmpdir()): Promise<void> {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    await Promise.allSettled(entries.filter((entry) => entry.isDirectory() && ["loom-images-", "loom-claude-", "loom-guard-"].some((prefix) => entry.name.startsWith(prefix)))
      .map((entry) => fs.rm(join(directory, entry.name), { recursive: true, force: true, maxRetries: 3 })));
  } catch { /* Retry on the next startup. */ }
}
