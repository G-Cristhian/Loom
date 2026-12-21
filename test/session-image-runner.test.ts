import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSessionRunner } from "../src/session-runner.js";
import { SessionFileStore } from "../src/session-files.js";
import type { SessionEvent } from "../src/sessions/session.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { sessionSpawnFixture } from "./cli-fixtures.js";
import { imageInput } from "./image-fixtures.js";

let root: string;
const runners: ReturnType<typeof createSessionRunner>[] = [];
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-image-runner-")); });
afterEach(async () => {
  for (const runner of runners.splice(0)) { runner.stopAll(); await vi.waitFor(() => expect(runner.busy()).toBe(false)); }
  vi.useRealTimers(); vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture(backend: "claude" | "gemini" | "codex" = "gemini") {
  const agent = savedAgent({ backend: { id: backend, model: "unknown-model" } });
  const agents = { list: vi.fn(async () => [agent]), readMemory: vi.fn(async () => ({ text: "", overLimit: false })), appendMemory: vi.fn(async () => "added" as const) };
  const sessions = new SessionFileStore(root); await sessions.initialize();
  const child = sessionSpawnFixture();
  const resolve = vi.fn(async () => ({ command: "/fake/cli", env: {} }));
  const runner = createSessionRunner({ agents, projects: { list: async () => [] }, sessions, workspace: root, spawn: child.start, kill: vi.fn<typeof process.kill>(() => true),
    claudeCli: { status: async () => ({ installed: true, signedIn: true, tokenSaved: false }), resolve },
    codexCli: { status: async () => ({ installed: true, signedIn: true }), resolve },
    geminiCli: { status: async () => ({ installed: true, ready: true }), resolve }, timeoutMs: 60_000 });
  runners.push(runner);
  const events: SessionEvent[] = [];
  const send = (id: string | null = null) => runner.send(id, { agentId: agent.id, text: "Describe", images: [imageInput(), imageInput("image/jpeg")] }, (event) => events.push(event));
  const spawned = () => vi.waitFor(() => expect(child.start).toHaveBeenCalled());
  const done = () => vi.waitFor(() => expect(runner.busy()).toBe(false));
  const directory = () => {
    const args = child.start.mock.calls.at(-1)![1];
    return args[args.indexOf("--include-directories") + 1];
  };
  return { ...child, agent, sessions, runner, events, send, spawned, done, directory };
}
it("saves images before starting Claude and sends their base64 with the prompt", async () => {
  const f = await fixture("claude");
  const result = await f.send();
  if (!("sessionId" in result)) throw new Error("Unexpected refusal");
  const saved = await f.sessions.get(result.sessionId);
  expect(saved.messages[0]).toMatchObject({ attachments: [{ type: "image/png", bytes: 8 }, { type: "image/jpeg", bytes: 4 }] });
  await f.spawned();
  const input = JSON.parse((f.children[0].stdin as PassThrough).read().toString());
  expect(input.message.content).toEqual([
    { type: "image", source: { type: "base64", media_type: "image/png", data: imageInput().data } },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: imageInput("image/jpeg").data } },
    { type: "text", text: "Describe" },
  ]);
  expect(f.start.mock.calls[0][1]).not.toContain("--include-directories");
  f.line({ type: "result", subtype: "success", result: "Answer" }); await f.done();
});
it.each(["done", "failed", "stopped", "timeout", "spawn failed", "stdin failed"])("cleans private Gemini images after %s", async (outcome) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = await fixture();
  if (outcome === "spawn failed") f.start.mockImplementationOnce(() => { throw new Error("fixture spawn failure"); });
  await f.send(); await f.spawned();
  const directory = f.directory();
  expect(directory.startsWith(join(tmpdir(), "loom-images-"))).toBe(true);
  if (outcome !== "spawn failed") {
    expect((await fs.stat(directory)).mode & 0o777).toBe(0o700);
    expect(await fs.readdir(directory)).toEqual(["image-1.png", "image-2.jpg"]);
    for (const [index, type] of (["image/png", "image/jpeg"] as const).entries()) {
      const path = join(directory, index ? "image-2.jpg" : "image-1.png");
      expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
      expect(await fs.readFile(path)).toEqual(Buffer.from(imageInput(type).data, "base64"));
    }
    expect((f.children[0].stdin as PassThrough).read().toString()).toContain(`Describe\n@${join(directory, "image-1.png").replace(/ /g, "\\ ")}\n@${join(directory, "image-2.jpg").replace(/ /g, "\\ ")}`);
  }
  if (outcome === "done") { f.line({ type: "message", role: "assistant", content: "Answer" }); f.line({ type: "result", status: "success" }); }
  if (outcome === "failed") f.line({ type: "result", status: "error" });
  if (outcome === "stopped") f.runner.stopAll();
  if (outcome === "stdin failed") f.children[0].stdin!.emit("error", new Error("fixture stdin failure"));
  if (outcome === "timeout") await vi.advanceTimersByTimeAsync(60_001);
  await f.done();
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.events.at(-1)).toMatchObject(outcome === "done" ? { type: "done" } : { type: "error", code: outcome === "timeout" ? "timeout" : "failed" });
});
it.each(["stopped", "timeout"])("cleans a folder still being prepared when %s", async (outcome) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = await fixture();
  const release = deferred<void>();
  const write = fs.writeFile.bind(fs);
  let directory: string | undefined;
  vi.spyOn(fs, "writeFile").mockImplementation(async (path, data, options) => {
    if (String(path).endsWith("image-1.png")) { directory = String(path).slice(0, -"/image-1.png".length); await release.promise; }
    return write(path, data, options);
  });
  await f.send();
  await vi.waitFor(() => expect(directory).toBeDefined());
  if (outcome === "stopped") f.runner.stopAll(); else await vi.advanceTimersByTimeAsync(60_001);
  release.resolve(); await f.done();
  expect(f.start).not.toHaveBeenCalled();
  await expect(fs.stat(directory!)).rejects.toMatchObject({ code: "ENOENT" });
});
it("uses a fresh Gemini folder for each resumed turn", async () => {
  const f = await fixture(); const sent = await f.send();
  if (!("sessionId" in sent)) throw new Error("Unexpected refusal");
  await f.spawned(); const first = f.directory();
  f.line({ type: "init", session_id: "gemini-thread" }); f.line({ type: "message", role: "assistant", content: "Answer" }); f.line({ type: "result", status: "success" });
  await f.done();
  await f.send(sent.sessionId); await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2));
  expect(f.directory()).not.toBe(first);
  expect(f.start.mock.calls[1][1]).toContain("--resume");
  expect((await f.sessions.get(sent.sessionId)).messages.at(-1)).toHaveProperty("attachments");
});
it("refuses Codex images before storing a message or spawning", async () => {
  const f = await fixture("codex");
  await expect(f.send()).rejects.toMatchObject({ code: "imagesUnsupported" });
  expect(await f.sessions.list()).toEqual([]);
  expect(f.start).not.toHaveBeenCalled(); expect(f.events).toEqual([]); expect(f.runner.busy()).toBe(false);
  const saved = await f.sessions.create({ agentId: f.agent.id, agentName: "Ada", agentBackend: "codex", text: "Earlier" });
  await expect(f.send(saved.id)).rejects.toMatchObject({ code: "imagesUnsupported" });
  expect(await f.sessions.get(saved.id)).toEqual(saved);
});
it("cleans a partially written Gemini temp folder if preparation fails", async () => {
  const f = await fixture();
  const write = fs.writeFile.bind(fs);
  let directory: string | undefined;
  vi.spyOn(fs, "writeFile").mockImplementation(async (path, data, options) => {
    if (String(path).endsWith("image-2.jpg")) {
      directory = String(path).slice(0, -"/image-2.jpg".length);
      throw new Error("fixture image write failure");
    }
    return write(path, data, options);
  });
  await f.send(); await f.done();
  expect(directory).toBeDefined(); expect(f.start).not.toHaveBeenCalled();
  await expect(fs.stat(directory!)).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
});
