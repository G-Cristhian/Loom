import fs from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { MAX_TRANSFER_BYTES } from "./agents/transfer-types.js";
import { readBounded } from "./bounded-file-reader.js";
import { TEMP_PREFIX } from "./safe-directory.js";
import { inside } from "./project-path.js";
import { StorageError } from "./storage-result.js";

export async function writeAgentExport(root: string, target: string, text: string): Promise<void> {
  if (Buffer.byteLength(text, "utf8") > MAX_TRANSFER_BYTES || inside(resolve(root), resolve(target))) throw new StorageError("invalid");
  const temporary = join(dirname(target), `${TEMP_PREFIX}loom-agents-${randomUUID()}`);
  const output = await fs.open(temporary, "wx", 0o600);
  let renamed = false;
  try {
    try { await output.writeFile(text, "utf8"); }
    finally { await output.close(); }
    await fs.rename(temporary, target);
    renamed = true;
  } finally { if (!renamed) await fs.rm(temporary, { force: true }); }
}

export async function readAgentImport(path: string): Promise<string | undefined> {
  const file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new StorageError("invalid");
    if (info.size > MAX_TRANSFER_BYTES) return undefined;
    const bytes = await readBounded(file, MAX_TRANSFER_BYTES, info.size);
    if (bytes.length > MAX_TRANSFER_BYTES) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally { await file.close(); }
}

export function agentExportFilename(name: string | null, date: Date): string {
  // Keep the dialog default a filename on both supported path syntaxes.
  const safe = name?.replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, "_").replace(/[ .]+$/, "").slice(0, 100);
  return `${safe || `loom-agents-${date.toISOString().slice(0, 10)}`}.loom-agents.json`;
}
