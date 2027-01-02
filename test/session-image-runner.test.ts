import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { createSessionRunner } from "../src/session-runner.js";
import { SessionFileStore } from "../src/session-files.js";
import type { SessionEvent } from "../src/sessions/session.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { sessionSpawnFixture } from "./cli-fixtures.js";
import { imageInput } from "./image-fixtures.js";

let root: string;
const runners: ReturnType<typeof createSessionRunner>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-image-runner-"));
});
afterEach(async () => {
  for (const runner of runners.splice(0)) {
    runner.stopAll();
    await vi.waitFor(() => expect(runner.busy()).toBe(false));
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture(backend: "claude" | "gemini" | "codex" = "gemini") {
  const agent = savedAgent({ backend: { id: backend, model: "unknown-model" } });
  const agents = {
    list: vi.fn(async () => [agent]),
    readMemory: vi.fn(async () => ({ text: "", overLimit: false })),
    claimCodexModelNotice: async () => false,
    appendMemory: vi.fn(async () => "added" as const),
  };
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const child = sessionSpawnFixture();
  const resolve = vi.fn(async () => ({ command: "/fake/cli", env: {} }));
  const kill = vi.fn<typeof process.kill>(() => true);
  const runner = createSessionRunner({
    agents,
    projects: { list: async () => [] },
    sessions,
    workspace: root,
    spawn: child.start,
    kill,
    claudeCli: {
      status: async () => ({ installed: true, signedIn: true, tokenSaved: false }),
      resolve,
    },
    codexCli: {
      status: async () => ({ installed: true, signedIn: true }),
      models: async () => ({
        models: [{ id: "gpt-6-astra", label: "Astra" }],
        defaultModel: "gpt-6-astra",
      }),
      resolve,
    },
    geminiCli: { status: async () => ({ installed: true, ready: true }), resolve },
    timeoutMs: 60_000,
  });
  runners.push(runner);
  const events: SessionEvent[] = [];
  const send = (id: string | null = null) =>
    runner.send(
      id,
      { agentId: agent.id, text: "Describe", images: [imageInput(), imageInput("image/jpeg")] },
      (event) => events.push(event),
    );
  const spawned = () => vi.waitFor(() => expect(child.start).toHaveBeenCalled());
  const done = () => vi.waitFor(() => expect(runner.busy()).toBe(false));
  const directory = () => {
    const args = child.start.mock.calls.at(-1)![1];
    return args[args.indexOf("--include-directories") + 1];
  };
  return { ...child, kill, agent, sessions, runner, events, send, spawned, done, directory };
}
it("saves images before starting Claude and sends their base64 with the prompt", async () => {
  const f = await fixture("claude");
  const result = await f.send();
  if (!("sessionId" in result)) throw new Error("Unexpected refusal");
  const saved = await f.sessions.get(result.sessionId);
  expect(saved.messages[0]).toMatchObject({
    attachments: [
      { type: "image/png", bytes: 8 },
      { type: "image/jpeg", bytes: 4 },
    ],
  });
  await f.spawned();
  const input = JSON.parse((f.children[0].stdin as PassThrough).read().toString());
  expect(input.message.content).toEqual([
    { type: "image", source: { type: "base64", media_type: "image/png", data: imageInput().data } },
    {
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: imageInput("image/jpeg").data },
    },
    { type: "text", text: "Describe" },
  ]);
  expect(f.start.mock.calls[0][1]).not.toContain("--include-directories");
  f.line({ type: "result", subtype: "success", result: "Answer" });
  await f.done();
});
it.each(["claude", "gemini"] as const)(
  "continues an image session with only its text on %s",
  async (backend) => {
    const f = await fixture(backend);
    const original = await f.sessions.create({
      agentId: f.agent.id,
      agentName: f.agent.identity.name,
      agentBackend: backend,
      text: "Earlier prompt",
      images: [imageInput()],
    });
    const result = await f.runner.send(
      null,
      { agentId: f.agent.id, text: "Continue", continueFrom: original.id },
      (event) => f.events.push(event),
    );
    if (!("sessionId" in result)) throw new Error("Unexpected refusal");
    const saved = await f.sessions.get(result.sessionId);
    expect(saved.continuedFrom).toEqual({
      sessionId: original.id,
      title: original.title,
      context: `${S.sessions.continue.user}\nEarlier prompt`,
    });
    expect(saved.messages).toHaveLength(1);
    expect(saved.messages[0]).not.toHaveProperty("attachments");
    expect(
      (await fs.readdir(join(root, "sessions", saved.id))).filter((name) => name !== "trace.json"),
    ).toEqual(["session.json"]);
    expect(await f.sessions.get(original.id)).toEqual(original);
    await f.spawned();
    const input = (f.children[0].stdin as PassThrough).read().toString();
    expect(f.start.mock.calls[0][1]).not.toContain("--include-directories");
    if (backend === "claude") {
      expect(JSON.parse(input).message.content).toBe("Continue");
      expect(f.start.mock.calls[0][1].join("\n")).toContain("Earlier prompt");
      f.line({ type: "result", subtype: "success", result: "Answer" });
    } else {
      expect(input).toContain("Earlier prompt");
      expect(input).not.toContain("picture.png");
      expect(input).not.toContain(imageInput().data);
      f.line({ type: "message", role: "assistant", content: "Answer" });
      f.line({ type: "result", status: "success" });
    }
    await f.done();
  },
);
it.each(["done", "failed", "stopped", "timeout", "spawn failed", "stdin failed"])(
  "cleans private Gemini images after %s",
  async (outcome) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = await fixture();
    if (outcome === "spawn failed")
      f.start.mockImplementationOnce(() => {
        throw new Error("fixture spawn failure");
      });
    await f.send();
    await f.spawned();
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
      expect((f.children[0].stdin as PassThrough).read().toString()).toContain(
        `Describe\n@${join(directory, "image-1.png").replace(/ /g, "\\ ")}\n@${join(directory, "image-2.jpg").replace(/ /g, "\\ ")}`,
      );
    }
    if (outcome === "done") {
      f.line({ type: "message", role: "assistant", content: "Answer" });
      f.line({ type: "result", status: "success" });
    }
    if (outcome === "failed") f.line({ type: "result", status: "error" });
    if (outcome === "stopped") f.runner.stopAll();
    if (outcome === "stdin failed")
      f.children[0].stdin!.emit("error", new Error("fixture stdin failure"));
    if (outcome === "timeout") await vi.advanceTimersByTimeAsync(60_001);
    await f.done();
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    expect(f.events.at(-1)).toMatchObject(
      outcome === "done"
        ? { type: "done" }
        : { type: "error", code: outcome === "timeout" ? "timeout" : "failed" },
    );
  },
);
it.each(["stopped", "timeout"])("cleans a folder still being prepared when %s", async (outcome) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = await fixture();
  const release = deferred<void>();
  const write = fs.writeFile.bind(fs);
  let directory: string | undefined;
  vi.spyOn(fs, "writeFile").mockImplementation(async (path, data, options) => {
    if (String(path).endsWith("image-1.png")) {
      directory = String(path).slice(0, -"/image-1.png".length);
      await release.promise;
    }
    return write(path, data, options);
  });
  await f.send();
  await vi.waitFor(() => expect(directory).toBeDefined());
  if (outcome === "stopped") f.runner.stopAll();
  else await vi.advanceTimersByTimeAsync(60_001);
  release.resolve();
  await f.done();
  expect(f.start).not.toHaveBeenCalled();
  await expect(fs.stat(directory!)).rejects.toMatchObject({ code: "ENOENT" });
});
it("uses a fresh Gemini folder for each resumed turn", async () => {
  const f = await fixture();
  const sent = await f.send();
  if (!("sessionId" in sent)) throw new Error("Unexpected refusal");
  await f.spawned();
  const first = f.directory();
  f.line({ type: "init", session_id: "gemini-thread" });
  f.line({ type: "message", role: "assistant", content: "Answer" });
  f.line({ type: "result", status: "success" });
  await f.done();
  await f.send(sent.sessionId);
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2));
  expect(f.directory()).not.toBe(first);
  expect(f.start.mock.calls[1][1]).toContain("--resume");
  expect((await f.sessions.get(sent.sessionId)).messages.at(-1)).toHaveProperty("attachments");
});
it("refuses Codex images before storing a message or spawning", async () => {
  const f = await fixture("codex");
  await expect(f.send()).rejects.toMatchObject({ code: "imagesUnsupported" });
  expect(await f.sessions.list()).toEqual([]);
  expect(f.start).not.toHaveBeenCalled();
  expect(f.events).toEqual([]);
  expect(f.runner.busy()).toBe(false);
  const saved = await f.sessions.create({
    agentId: f.agent.id,
    agentName: "Ada",
    agentBackend: "codex",
    text: "Earlier",
  });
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
  await f.send();
  await f.done();
  expect(directory).toBeDefined();
  expect(f.start).not.toHaveBeenCalled();
  await expect(fs.stat(directory!)).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
});

it("keeps a successful reply successful when image cleanup fails without another kill", async () => {
  const f = await fixture();
  const sent = await f.send();
  await f.spawned();
  if (!("sessionId" in sent)) throw new Error("Unexpected refusal");
  const directory = f.directory();
  const rm = fs.rm.bind(fs);
  const remove = vi.spyOn(fs, "rm").mockImplementation(async (path, options) => {
    if (path === directory) throw new Error("fixture cleanup failure");
    return rm(path, options);
  });
  f.line({ type: "message", role: "assistant", content: "Answer" });
  f.line({ type: "result", status: "success" });
  await f.done();
  expect(remove).toHaveBeenCalledWith(directory, { recursive: true, force: true, maxRetries: 3 });
  expect(f.events.at(-1)).toMatchObject({ type: "done", message: { text: "Answer" } });
  expect(f.events.some((event) => event.type === "error")).toBe(false);
  expect((await f.sessions.get(sent.sessionId)).messages.at(-1)).not.toHaveProperty("failed");
  expect(f.children[0].kill).not.toHaveBeenCalled();
  expect(f.kill).not.toHaveBeenCalled();
  await rm(directory, { recursive: true, force: true });
});
it("stays busy until a stopped turn finishes image cleanup", async () => {
  const f = await fixture();
  await f.send();
  await f.spawned();
  const directory = f.directory();
  const cleanup = deferred<void>();
  const rm = fs.rm.bind(fs);
  vi.spyOn(fs, "rm").mockImplementation(async (path, options) => {
    if (path === directory) await cleanup.promise;
    return rm(path, options);
  });
  f.runner.stopAll();
  await vi.waitFor(() => expect(fs.rm).toHaveBeenCalledWith(directory, expect.anything()));
  expect(f.runner.busy()).toBe(true);
  cleanup.resolve();
  await f.done();
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});
it("refuses a comma in the Gemini temp folder before spawning and cleans it up", async () => {
  const f = await fixture();
  const directory = join(root, "temp,folder", "loom-images-comma");
  await fs.mkdir(directory, { recursive: true });
  const mkdtemp = fs.mkdtemp.bind(fs);
  vi.spyOn(fs, "mkdtemp").mockImplementation((prefix, options) =>
    String(prefix).endsWith("loom-images-")
      ? (Promise.resolve(directory) as ReturnType<typeof fs.mkdtemp>)
      : mkdtemp(prefix, options),
  );
  await f.send();
  await f.done();
  expect(f.start).not.toHaveBeenCalled();
  expect(f.events).toContainEqual(
    expect.objectContaining({
      type: "message",
      message: expect.objectContaining({ role: "notice", text: S.sessions.images.commaPath }),
    }),
  );
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});
