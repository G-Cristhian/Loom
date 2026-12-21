import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { KNOWLEDGE_MODEL } from "./agents/knowledge-vectors.js";
import { lstatIfPresent } from "./safe-directory.js";

/** hub.js uses remote URL keys for custom caches, including its return_path reads. */
export function createKnowledgeModelCache(cacheDir: string) {
  const root = resolve(cacheDir);
  if (!isAbsolute(cacheDir) || basename(root) !== "models") throw new Error("Invalid model cache directory");
  const model = join(root, KNOWLEDGE_MODEL);
  function filePath(key: string): string | undefined {
    const prefix = `https://huggingface.co/${KNOWLEDGE_MODEL}/resolve/main/`;
    if (!key.startsWith(prefix)) return;
    const name = decodeURIComponent(key.slice(prefix.length));
    if (!name || name.split("/").some((part) => !part || part === "." || part === "..")
      || /[\\\0?#]/.test(name)) throw new Error("Invalid model cache key");
    const path = resolve(model, name);
    if (!path.startsWith(model + sep)) throw new Error("Invalid model cache key");
    return path;
  }
  // Refuse links as well as lexical escapes, for reads, writes and repair deletion.
  async function checked(path: string, create = false): Promise<boolean> {
    const suffix = relative(root, path);
    if (suffix.startsWith("..") || isAbsolute(suffix)) throw new Error("Invalid model cache path");
    // The data folder itself may sit under a linked home folder; only links from models/ down are refused.
    const parts = [root];
    for (const part of suffix.split(sep).filter(Boolean)) parts.push(join(parts.at(-1)!, part));
    for (const [i, part] of parts.entries()) {
      let info = await lstatIfPresent(part);
      const directory = i < parts.length - 1;
      if (!info && create && directory) {
        await fs.mkdir(part, { recursive: true, mode: 0o700 });
        info = await fs.lstat(part);
      }
      if (!info) return false;
      if (info.isSymbolicLink() || (directory && !info.isDirectory())) throw new Error("Invalid model cache path");
    }
    return true;
  }
  return {
    async match(key: string): Promise<Response | undefined> {
      const path = filePath(key);
      if (!path || !await checked(path)) return;
      const info = await fs.stat(path);
      if (!info.isFile()) return;
      return new Response(new Uint8Array(await fs.readFile(path)), { headers: { "Content-Length": String(info.size) } });
    },
    async put(key: string, response: Response): Promise<void> {
      const path = filePath(key);
      if (!path) throw new Error("Invalid model cache key");
      await checked(path, true);
      const temporary = join(dirname(path), `.tmp-${randomUUID()}`);
      const file = await fs.open(temporary, "wx", 0o600);
      try {
        if (!response.ok || !response.body) throw new Error("Invalid model cache response");
        const reader = response.body.getReader();
        let size = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            await file.writeFile(value); size += value.byteLength;
          }
        } finally { reader.releaseLock(); }
        const expected = response.headers.get("Content-Length");
        const encoding = response.headers.get("Content-Encoding");
        // fetch has already decompressed encoded responses; their wire length can differ.
        if ((!encoding || encoding === "identity") && expected !== null && Number(expected) !== size) throw new Error("Incomplete model download");
        await file.sync();
        await file.close();
        await checked(path);
        await fs.rename(temporary, path);
      } finally {
        await file.close();
        await fs.rm(temporary, { force: true });
      }
    },
    async hasModel(): Promise<boolean> {
      const path = join(model, "onnx", "model_quantized.onnx");
      return await checked(path) && (await fs.stat(path)).isFile();
    },
    async repair(): Promise<boolean> {
      if (!await checked(model)) return false;
      const entries = await fs.readdir(model, { recursive: true, withFileTypes: true });
      if (!entries.some((entry) => entry.isFile() && !entry.name.startsWith(".tmp-"))) return false;
      await fs.rm(model, { recursive: true, force: true });
      return true;
    },
  };
}
