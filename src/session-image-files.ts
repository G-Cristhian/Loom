import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StorageError } from "./storage-result.js";
import { IMAGE_EXTENSIONS, imageInputs, type ImageType } from "./sessions/session-images.js";

export function detectImageType(bytes: Uint8Array): ImageType | undefined {
  const starts = (signature: number[], offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte);
  if (starts([137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (starts([255, 216, 255])) return "image/jpeg";
  if (starts([82, 73, 70, 70]) && starts([87, 69, 66, 80], 8)) return "image/webp";
  if (starts([71, 73, 70, 56, 55, 97]) || starts([71, 73, 70, 56, 57, 97])) return "image/gif";
  return undefined;
}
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
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
}
