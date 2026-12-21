import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";

it("emits a sibling worker that answers an offline model request with an error and stays alive", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-built-embed-"));
  let worker: Worker | undefined;
  try {
    const compiled = join(root, "compiled");
    await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)),
      "--project", fileURLToPath(new URL("../tsconfig.json", import.meta.url)), "--outDir", compiled], { timeout: 20_000 });
    await fs.writeFile(join(root, "package.json"), '{"type":"module"}');
    await fs.symlink(fileURLToPath(new URL("../node_modules", import.meta.url)), join(root, "node_modules"));
    const entry = join(compiled, "knowledge-embed-worker.js"); expect((await fs.stat(entry)).isFile()).toBe(true);
    worker = new Worker(entry, { workerData: { cacheDir: join(root, "absent-models"), allowRemoteModels: false },
      execArgv: ["--import", "data:text/javascript,globalThis.fetch=()=>{throw new Error('Network disabled in test')}"] });
    const phases: string[] = [];
    const response = new Promise<unknown>((resolve, reject) => {
      worker!.on("message", (message) => {
        phases.push(message.type); if (message.type === "error" || message.type === "result") resolve(message);
      });
      worker!.once("error", reject); worker!.once("exit", (code) => reject(new Error(`Worker exited: ${code}`)));
    });
    worker.postMessage({ id: 1, texts: ["A fictional test document."] });
    expect(await response).toEqual({ id: 1, type: "error", error: "Knowledge embedding failed" });
    expect(phases).toEqual(["model", "error"]); expect(worker.threadId).toBeGreaterThan(0);
  } finally { await worker?.terminate(); await fs.rm(root, { recursive: true, force: true }); }
}, 30_000);
