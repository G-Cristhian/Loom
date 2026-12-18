import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkflowFileStore } from "../src/workflow-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { createSessionRunner } from "../src/session-runner.js";
import { RUN_TIMEOUT_MS } from "../src/run-resources.js";
import { claudeFixture, codexFixture, geminiFixture, sessionSpawnFixture } from "./cli-fixtures.js";
import { createWorkflowRunner } from "../src/workflow-runner.js";
import { MAX_REPLY_TEXT } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { workflowDate, workflowInput, workflowRun, workflowStep } from "./workflow-fixtures.js";

let root: string;
let store: WorkflowFileStore;
const running = new Set<string>();
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-workflow-runs-"));
  store = new WorkflowFileStore(root, async () => true, async () => true, (id) => running.has(id));
  await store.initialize();
});
afterEach(async () => { running.clear(); vi.restoreAllMocks(); vi.useRealTimers(); await fs.rm(root, { recursive: true, force: true }); });
const folder = (id: string) => join(root, "workflows", id);
const filename = (run = workflowRun()) => `${run.startedAt.replace(/[-:.]/g, "")}-${run.id}.json`;
it("creates runs lazily, replaces one timestamp-named file atomically, sorts newest first and never changes workflow.json", async () => {
  const saved = await store.create(workflowInput()); const original = await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8");
  await store.initialize(); expect(await fs.readdir(folder(saved.id))).toEqual(["workflow.json"]);
  expect(await store.listRuns(saved.id)).toEqual([]);
  const rename = vi.spyOn(fs, "rename"); const write = vi.spyOn(fs, "writeFile");
  const run = workflowRun(); await store.writeRun(saved.id, run, saved.createdAt);
  expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([filename(run)]);
  expect(filename(run)).toMatch(/^\d{8}T\d{9}Z-[a-z0-9-]+\.json$/);
  run.steps[0].status = "running"; run.steps[0].prompt = "Review ";
  await store.writeRun(saved.id, run, saved.createdAt);
  expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([filename(run)]);
  expect(await store.listRuns(saved.id)).toEqual([run]);
  const newer = workflowRun({ id: "newer", startedAt: "2026-12-19T12:00:00.001Z" });
  await store.writeRun(saved.id, newer, saved.createdAt); expect(await store.listRuns(saved.id)).toEqual([newer, run]);
  expect(rename).toHaveBeenCalledWith(expect.stringContaining(".tmp-"), join(folder(saved.id), "runs", filename(run)));
  expect(write).toHaveBeenCalledWith(expect.stringContaining(".tmp-"), expect.any(String), { encoding: "utf8", flag: "wx", mode: 0o600 });
  expect(await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8")).toBe(original);
  await store.delete(saved.id); expect(await fs.readdir(join(root, "workflows"))).toEqual([]);
});
it("skips corrupt, invalid, temporary, non-files, symlinks and oversized run files", async () => {
  const saved = await store.create(workflowInput()); const run = workflowRun(); await store.writeRun(saved.id, run, saved.createdAt);
  const directory = join(folder(saved.id), "runs");
  for (const [name, contents] of [["broken", "{"], ["invalid", "{}"], ["edited", JSON.stringify({ ...run, steps: [{ ...run.steps[0], status: "unknown" }] })]]) {
    await fs.writeFile(join(directory, filename({ ...run, id: name })), contents);
  }
  await fs.writeFile(join(directory, ".tmp-hidden.json"), JSON.stringify(run));
  await fs.mkdir(join(directory, filename({ ...run, id: "directory" })));
  await fs.symlink(join(directory, filename(run)), join(directory, filename({ ...run, id: "linked" })));
  const oversized = await fs.open(join(directory, filename({ ...run, id: "oversized" })), "w");
  await oversized.truncate(33 * 1024 * 1024); await oversized.close();
  expect(await store.listRuns(saved.id)).toEqual([run]);
  await store.initialize(); expect((await store.listRuns(saved.id))[0].status).toBe("failed");
});
it.each(["pending", "running", "between"])("recovers an interrupted %s run in place without changing completed steps or workflow files", async (kind) => {
  const saved = await store.create(workflowInput()); const run = workflowRun();
  const original = await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8");
  if (kind !== "pending") run.steps[0] = { ...run.steps[0], status: "done", response: "  Full\nreply  ", sessionId: "session-one" };
  if (kind === "running") run.steps[1] = { ...run.steps[1], status: "running", prompt: "  Actual prompt  ", sessionId: "session-two" };
  await store.writeRun(saved.id, run, saved.createdAt);
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-12-20T00:00:00.000Z");
  const restarted = new WorkflowFileStore(root, async () => true, async () => true); await restarted.initialize();
  const [recovered] = await restarted.listRuns(saved.id);
  expect(recovered).toMatchObject({ id: run.id, status: "failed", finishedAt: "2026-12-20T00:00:00.000Z" });
  const index = kind === "pending" ? 0 : 1;
  expect(recovered.steps[index]).toMatchObject({ ...run.steps[index], status: "failed", error: S.workflows.runErrors.closedDuringRun });
  for (const step of recovered.steps.slice(index + 1)) expect(step.status).toBe("cancelled");
  if (index) expect(recovered.steps[0]).toEqual(run.steps[0]);
  expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([filename(run)]);
  expect(await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8")).toBe(original);
  const before = await fs.readFile(join(folder(saved.id), "runs", filename(run)), "utf8");
  await restarted.initialize(); expect(await fs.readFile(join(folder(saved.id), "runs", filename(run)), "utf8")).toBe(before);
});
it("refuses deleting a running workflow within the same queue and allows deletion after it finishes", async () => {
  const saved = await store.create(workflowInput()); const gate = deferred(); const started = deferred(); const write = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => { started.resolve(); await gate.promise; return write(...args); });
  const saving = store.writeRun(saved.id, workflowRun(), saved.createdAt); await started.promise;
  const deleting = store.delete(saved.id); running.add(saved.id); gate.resolve(); await saving;
  await expect(deleting).rejects.toMatchObject({ code: "busy" }); expect(await store.get(saved.id)).toEqual(saved);
  running.delete(saved.id); await store.delete(saved.id); expect(await store.get(saved.id)).toBeUndefined();
});
it("refuses missing/replaced workflows and invalid ids without recreating folders", async () => {
  const saved = await store.create(workflowInput());
  expect(await store.writeRun(saved.id, workflowRun(), workflowDate)).toBe(false);
  await store.delete(saved.id); expect(await store.writeRun(saved.id, workflowRun(), saved.createdAt)).toBe(false);
  for (const id of [null, "../bad", "", "a/b"]) {
    await expect(store.listRuns(id)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.writeRun(id, workflowRun(), saved.createdAt)).rejects.toMatchObject({ code: "invalid" });
  }
  expect(await fs.readdir(join(root, "workflows"))).toEqual([]);
});
it("retains the previous run after an atomic replacement fails", async () => {
  const saved = await store.create(workflowInput()); const run = workflowRun(); await store.writeRun(saved.id, run, saved.createdAt);
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk"));
  await expect(store.writeRun(saved.id, { ...run, steps: run.steps.map((step, index) => index ? step : { ...step, status: "running" }) }, saved.createdAt)).rejects.toThrow();
  expect(await store.listRuns(saved.id)).toEqual([run]); expect(await fs.readdir(join(root, "workflows"))).toEqual([saved.id]);
});
it("stores maximum replies verbatim and rejects unknown fields and inconsistent run states", async () => {
  const saved = await store.create(workflowInput());
  const run = workflowRun({ status: "done", finishedAt: workflowDate, steps: [{ stepId: "one", agentId: "ada", prompt: "Prompt", status: "done", response: " ".repeat(MAX_REPLY_TEXT), sessionId: "session-one" }] });
  await store.writeRun(saved.id, run, saved.createdAt); expect(await store.listRuns(saved.id)).toEqual([run]);
  for (const bad of [{ ...run, extra: true }, { ...run, finishedAt: undefined }, { ...run, status: "running" as const }, { ...run, steps: [{ ...run.steps[0], response: "x".repeat(MAX_REPLY_TEXT + 1) }] }, { ...run, steps: [run.steps[0], run.steps[0]] }]) {
    await expect(store.writeRun(saved.id, bad, saved.createdAt)).rejects.toMatchObject({ code: "invalid" });
  }
});
it("runs through the real store with fake sessions and protects deletion throughout the run", async () => {
  let engine!: ReturnType<typeof createWorkflowRunner>;
  store = new WorkflowFileStore(root, async () => true, async () => true, (id) => engine.isRunning(id));
  engine = createWorkflowRunner({ workflows: store, agents: { get: async () => savedAgent() }, projects: { get: async () => undefined },
    runner: { send: async () => ({ sessionId: "normal-session" }) } });
  const saved = await store.create(workflowInput());
  try {
    await engine.run(saved.id); await expect(store.delete(saved.id)).rejects.toMatchObject({ code: "busy" });
    await vi.waitFor(async () => expect((await store.listRuns(saved.id))[0].steps[0].sessionId).toBe("normal-session"));
    await engine.stop(); expect((await store.listRuns(saved.id))[0]).toMatchObject({ status: "failed", steps: [{ status: "failed", sessionId: "normal-session" }] });
    await store.delete(saved.id);
  } finally { await engine.stop(); }
});

it.each([false, true])("uses the normal session runner and files with fake CLI processes, timeout: %s", async (timeout) => {
  vi.useFakeTimers(); vi.setSystemTime(workflowDate);
  const agent = savedAgent({ backend: { id: "claude", model: "fixture-model" } });
  const agents = { get: async () => agent, list: async () => [agent] };
  const projects = { get: async () => undefined, list: async () => [] };
  const sessions = new SessionFileStore(root); await sessions.initialize();
  const claude = claudeFixture(); const codex = codexFixture(); const gemini = geminiFixture(); const children = sessionSpawnFixture();
  vi.spyOn(claude.cli, "status").mockResolvedValue({ installed: true, signedIn: true, tokenSaved: false });
  const runner = createSessionRunner({ agents, projects, sessions, claudeCli: claude.cli, codexCli: codex.cli, geminiCli: gemini.cli,
    workspace: await sessions.ensureWorkspace(), spawn: children.start, kill: vi.fn<typeof process.kill>(() => true) });
  const engine = createWorkflowRunner({ workflows: store, agents, projects, runner });
  const saved = await store.create(workflowInput({ steps: ["one", "two", "three"].map((id) => workflowStep({ id, prompt: "Review {{output}}" })) }));
  try {
    await engine.run(saved.id); await vi.waitFor(() => expect(children.start).toHaveBeenCalledOnce(), { interval: 1 });
    if (timeout) {
      await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS - 1000); expect(engine.isRunning(saved.id)).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false), { interval: 1 });
      expect((await store.listRuns(saved.id))[0]).toMatchObject({ status: "failed", steps: [
        { status: "failed", error: S.schedules.reasons.timeout, sessionId: expect.any(String) }, { status: "cancelled" }, { status: "cancelled" },
      ] });
      expect(await sessions.list()).toHaveLength(1);
    } else {
      for (let index = 0; index < 3; index++) {
        await vi.waitFor(() => expect(children.start).toHaveBeenCalledTimes(index + 1), { interval: 1 });
        children.line({ type: "result", subtype: "success", result: `Reply ${index + 1}` });
      }
      await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false), { interval: 1 });
      const [run] = await store.listRuns(saved.id); expect(run.status).toBe("done");
      expect(await sessions.list()).toHaveLength(3); expect(new Set(run.steps.map((step) => step.sessionId)).size).toBe(3);
      for (const [index, step] of run.steps.entries()) {
        const session = await sessions.get(step.sessionId!);
        expect(session.title).toContain(`step ${index + 1} of 3`);
        expect(session.messages.map((message) => message.text)).toEqual([index ? `Review Reply ${index}` : "Review ", `Reply ${index + 1}`]);
      }
    }
  } finally { runner.stopAll(); await engine.stop(); }
});
