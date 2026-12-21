import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { KnowledgeWorker } from "../src/knowledge-jobs.js";
let root: string, start: KnowledgeWorker;
beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-built-worker-"));
  const compiled = join(root, "compiled");
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)),
    "--project", fileURLToPath(new URL("../tsconfig.json", import.meta.url)), "--outDir", compiled], { timeout: 15_000 });
  await fs.writeFile(join(root, "package.json"), '{"type":"module"}');
  await fs.symlink(fileURLToPath(new URL("../node_modules", import.meta.url)), join(root, "node_modules"));
  expect((await fs.stat(join(compiled, "knowledge-worker.js"))).isFile()).toBe(true);
  start = (await import(pathToFileURL(join(compiled, "knowledge-jobs.js")).href)).startKnowledgeWorker;
}, 20_000);
afterAll(async () => { await fs.rm(root, { recursive: true, force: true }); });

it("runs the emitted ESM worker with real PDF and DOCX extraction while main remains responsive", async () => {
  const folder = join(root, "docs"); await fs.mkdir(folder);
  const fixtures = new URL("./fixtures/knowledge/", import.meta.url);
  for (const name of ["tiny.pdf", "tiny.docx"]) await fs.copyFile(new URL(name, fixtures), join(folder, name));
  await fs.writeFile(join(folder, "note.md"), "A pretend starship keeps a garden.");
  const progress: number[] = [];
  const task = start({ folder, force: false }, (done) => progress.push(done));
  let ticks = 0; const timer = setInterval(() => ticks++, 1);
  try {
    const index = await task.result;
    expect(index.chunks).toHaveLength(3); expect(Object.values(index.files).every((entry) => entry.status === "ok")).toBe(true);
    expect(progress).toEqual([0, 1, 2, 3]); expect(ticks).toBeGreaterThan(0);
    const cached = start({ folder, previous: index, force: false }, () => {});
    try { expect((await cached.result).chunks).toEqual(index.chunks); } finally { cached.cancel(); }
  } finally { clearInterval(timer); task.cancel(); }
});
it("rejects a failed worker run without exposing file errors", async () => {
  const task = start({ folder: join(root, "missing"), force: false }, () => {});
  try { await expect(task.result).rejects.toThrow("Knowledge indexing failed"); } finally { task.cancel(); }
});
it("settles a cancelled worker so the job queue can advance", async () => {
  const task = start({ folder: root, force: false }, () => {});
  const result = expect(task.result).rejects.toThrow("Knowledge worker exited"); task.cancel(); await result;
});
