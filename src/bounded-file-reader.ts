import type { FileHandle } from "node:fs/promises";

export const looksBinary = (bytes: Buffer) => bytes.subarray(0, 8192).includes(0);

/** Read at most limit + 1 bytes, allocating more only when the file grows. */
export async function readBounded(file: FileHandle, limit: number, size: number, signal?: AbortSignal): Promise<Buffer> {
  let buffer = Buffer.alloc(Math.min(size, limit) + 1);
  let length = 0;
  while (length < limit + 1) {
    signal?.throwIfAborted();
    if (length === buffer.length) {
      const larger = Buffer.alloc(Math.min(buffer.length * 2, limit + 1));
      buffer.copy(larger, 0, 0, length);
      buffer = larger;
    }
    const { bytesRead } = await file.read(buffer, length, Math.min(8192, buffer.length - length), null);
    signal?.throwIfAborted();
    if (!bytesRead) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
}
