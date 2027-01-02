import { StorageError } from "../storage-result.js";
import { object, validSlugId } from "../text-validation.js";

export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 3.75 * 1024 * 1024;
export const MAX_IMAGES_BYTES = 12 * 1024 * 1024;
export const IMAGE_EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;
export type ImageType = keyof typeof IMAGE_EXTENSIONS;
export interface SessionImageInput {
  name: string;
  type: string;
  data: string;
}
export interface SessionAttachment {
  file: string;
  name: string;
  type: ImageType;
  bytes: number;
}

export function detectImageType(bytes: Uint8Array): ImageType | undefined {
  const starts = (signature: number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);
  if (starts([137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (starts([255, 216, 255])) return "image/jpeg";
  if (starts([82, 73, 70, 70]) && starts([87, 69, 66, 80], 8)) return "image/webp";
  if (starts([71, 73, 70, 56, 55, 97]) || starts([71, 73, 70, 56, 57, 97])) return "image/gif";
  return undefined;
}
export function imageBytes(data: string): number {
  return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
}

function imageType(value: unknown): value is ImageType {
  return typeof value === "string" && Object.hasOwn(IMAGE_EXTENSIONS, value);
}
function imageName(value: unknown): string {
  if (typeof value !== "string") throw new StorageError("invalid");
  const name = value
    .replace(/[\\/\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .trim()
    .slice(0, 120)
    .trim();
  if (!name) throw new StorageError("invalid");
  return name;
}
export function attachmentFile(value: unknown): string {
  if (typeof value !== "string") throw new StorageError("invalid");
  const match = /^(.*)-([1-4])\.(png|jpg|webp|gif)$/.exec(value);
  if (!match || match[0] !== value || !validSlugId(match[1])) throw new StorageError("invalid");
  return value;
}
export function imageInputs(value: unknown): SessionImageInput[] {
  if (!Array.isArray(value) || value.length > MAX_IMAGES) throw new StorageError("invalid");
  let total = 0;
  return value.map((item) => {
    const raw = object(item);
    const data = raw.data;
    if (
      !imageType(raw.type) ||
      typeof data !== "string" ||
      !data.length ||
      data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3) ||
      data.length % 4 ||
      /[^A-Za-z0-9+/=]/.test(data) ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
    )
      throw new StorageError("invalid");
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    const last = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(
      data[data.length - padding - 1],
    );
    const bytes = imageBytes(data);
    total += bytes;
    if (
      !bytes ||
      bytes > MAX_IMAGE_BYTES ||
      total > MAX_IMAGES_BYTES ||
      (padding === 2 && last & 15) ||
      (padding === 1 && last & 3)
    ) {
      throw new StorageError("invalid");
    }
    return { name: imageName(raw.name), type: raw.type, data };
  });
}
export function messageAttachments(value: unknown, messageId: string): SessionAttachment[] {
  if (!Array.isArray(value) || value.length > MAX_IMAGES) throw new StorageError("invalid");
  let total = 0;
  return value.map((item, index) => {
    const raw = object(item);
    if (
      !imageType(raw.type) ||
      !Number.isInteger(raw.bytes) ||
      (raw.bytes as number) <= 0 ||
      (raw.bytes as number) > MAX_IMAGE_BYTES
    ) {
      throw new StorageError("invalid");
    }
    const file = attachmentFile(raw.file);
    const name = imageName(raw.name);
    total += raw.bytes as number;
    if (
      file !== `${messageId}-${index + 1}.${IMAGE_EXTENSIONS[raw.type]}` ||
      name !== raw.name ||
      total > MAX_IMAGES_BYTES
    )
      throw new StorageError("invalid");
    return { file, name, type: raw.type, bytes: raw.bytes as number };
  });
}
