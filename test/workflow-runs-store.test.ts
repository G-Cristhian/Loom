import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkflowFileStore } from "../src/workflow-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { createSessionRunner } from "../src/session-runner.js";
import { RUN_TIMEOUT_MS } from "../src/turn-timeouts.js";
import { claudeFixture, codexFixture, geminiFixture, sessionSpawnFixture } from "./cli-fixtures.js";
import { createWorkflowRunner } from "../src/workflow-runner.js";
import { MAX_RUNS_BYTES } from "../src/run-file-reader.js";
import { MAX_REPLY_TEXT } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import {
  pausedWorkflowRun,
  workflowCondition,
  workflowDate,
  workflowInput,
  workflowRun,
  workflowStep,
} from "./workflow-fixtures.js";

let root: string;
let store: WorkflowFileStore;
const running = new Set<string>();
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-workflow-runs-"));
  store = new WorkflowFileStore(
    root,
    async () => true,
    async () => true,
    (id) => running.has(id),
  );
  await store.initialize();
});
afterEach(async () => {
  running.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});
const folder = (id: string) => join(root, "workflows", id);
const filename = (run = workflowRun()) => `${run.startedAt.replace(/[-:.]/g, "")}-${run.id}.json`;
it("creates runs lazily, replaces one timestamp-named file atomically, sorts newest first and never changes workflow.json", async () => {
  const saved = await store.create(workflowInput());
  const original = await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8");
  await store.initialize();
  expect(await fs.readdir(folder(saved.id))).toEqual(["workflow.json"]);
  expect(await store.listRuns(saved.id)).toEqual([]);
  const rename = vi.spyOn(fs, "rename");
  const write = vi.spyOn(fs, "writeFile");
  const run = workflowRun();
  await store.writeRun(saved.id, run, saved.createdAt);
  expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([filename(run)]);
  expect(filename(run)).toMatch(/^\d{8}T\d{9}Z-[a-z0-9-]+\.json$/);
  run.steps[0].status = "running";
  run.steps[0].prompt = "Review ";
  await store.writeRun(saved.id, run, saved.createdAt);
  expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([filename(run)]);
  expect(await store.listRuns(saved.id)).toEqual([run]);
  const newer = workflowRun({ id: "newer", startedAt: "2026-12-19T12:00:00.001Z" });
  await store.writeRun(saved.id, newer, saved.createdAt);
  expect(await store.listRuns(saved.id)).toEqual([newer, run]);
  expect(rename).toHaveBeenCalledWith(
    expect.stringContaining(".tmp-"),
    join(folder(saved.id), "runs", filename(run)),
  );
  expect(write).toHaveBeenCalledWith(expect.stringContaining(".tmp-"), expect.any(String), {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  expect(await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8")).toBe(original);
  await store.delete(saved.id);
  expect(await fs.readdir(join(root, "workflows"))).toEqual([]);
});
it("skips corrupt, invalid, temporary, non-files, symlinks and oversized run files", async () => {
  const saved = await store.create(workflowInput());
  const run = workflowRun();
  await store.writeRun(saved.id, run, saved.createdAt);
  const directory = join(folder(saved.id), "runs");
  for (const [name, contents] of [
    ["broken", "{"],
    ["invalid", "{}"],
    ["edited", JSON.stringify({ ...run, steps: [{ ...run.steps[0], status: "unknown" }] })],
  ]) {
    await fs.writeFile(join(directory, filename({ ...run, id: name })), contents);
  }
  await fs.writeFile(join(directory, ".tmp-hidden.json"), JSON.stringify(run));
  await fs.mkdir(join(directory, filename({ ...run, id: "directory" })));
  await fs.symlink(
    join(directory, filename(run)),
    join(directory, filename({ ...run, id: "linked" })),
  );
  const oversized = await fs.open(join(directory, filename({ ...run, id: "oversized" })), "w");
  await oversized.truncate(33 * 1024 * 1024);
  await oversized.close();
  expect(await store.listRuns(saved.id)).toEqual([run]);
  await store.initialize();
  expect((await store.listRuns(saved.id))[0].status).toBe("failed");
});
it.each(["pending", "running", "between"])(
  "recovers an interrupted %s run in place without changing completed steps or workflow files",
  async (kind) => {
    const saved = await store.create(workflowInput());
    const run = workflowRun();
    const original = await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8");
    if (kind !== "pending")
      run.steps[0] = {
        ...run.steps[0],
        status: "done",
        response: "  Full\nreply  ",
        sessionId: "session-one",
      };
    if (kind === "running")
      run.steps[1] = {
        ...run.steps[1],
        status: "running",
        prompt: "  Actual prompt  ",
        sessionId: "session-two",
      };
    await store.writeRun(saved.id, run, saved.createdAt);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-20T00:00:00.000Z");
    const restarted = new WorkflowFileStore(
      root,
      async () => true,
      async () => true,
      () => false,
    );
    await restarted.initialize();
    const [recovered] = await restarted.listRuns(saved.id);
    expect(recovered).toMatchObject({
      id: run.id,
      status: "failed",
      finishedAt: "2026-12-20T00:00:00.000Z",
    });
    const index = kind === "pending" ? 0 : 1;
    expect(recovered.steps[index]).toMatchObject({
      ...run.steps[index],
      status: "failed",
      error: S.workflows.runErrors.closedDuringRun,
    });
    for (const step of recovered.steps.slice(index + 1)) expect(step.status).toBe("cancelled");
    if (index) expect(recovered.steps[0]).toEqual(run.steps[0]);
    expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([filename(run)]);
    expect(await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8")).toBe(original);
    const before = await fs.readFile(join(folder(saved.id), "runs", filename(run)), "utf8");
    await restarted.initialize();
    expect(await fs.readFile(join(folder(saved.id), "runs", filename(run)), "utf8")).toBe(before);
  },
);
it.each(["file", "symlink", "unreadable"])(
  "isolates a workflow whose runs directory is a %s during startup",
  async (kind) => {
    const broken = await store.create(workflowInput({ name: "Broken" }));
    const healthy = await store.create(workflowInput({ name: "Healthy" }));
    const run = workflowRun();
    await store.writeRun(broken.id, run, broken.createdAt);
    await store.writeRun(healthy.id, run, healthy.createdAt);
    const directory = join(folder(broken.id), "runs");
    const target = join(root, "original-runs");
    const original = await fs.readFile(join(directory, filename(run)), "utf8");
    if (kind === "unreadable") {
      const lstat = fs.lstat.bind(fs);
      vi.spyOn(fs, "lstat").mockImplementation((async (...args: Parameters<typeof lstat>) => {
        if (args[0] === directory) throw Object.assign(new Error("unreadable"), { code: "EACCES" });
        return lstat(...args);
      }) as typeof fs.lstat);
    } else {
      await fs.rename(directory, target);
      if (kind === "file") await fs.writeFile(directory, "leave alone");
      else await fs.symlink(target, directory);
    }
    await expect(store.initialize()).resolves.toBeUndefined();
    expect((await store.listRuns(healthy.id))[0].status).toBe("failed");
    vi.restoreAllMocks();
    expect(
      await fs.readFile(join(kind === "unreadable" ? directory : target, filename(run)), "utf8"),
    ).toBe(original);
    if (kind === "file") expect(await fs.readFile(directory, "utf8")).toBe("leave alone");
    if (kind === "symlink") expect(await fs.readlink(directory)).toBe(target);
  },
);
it.each(["ENOSPC", "EACCES"])(
  "continues recovery in the same and other workflows after a rewrite fails with %s",
  async (code) => {
    const broken = await store.create(workflowInput({ name: "Broken" }));
    const healthy = await store.create(workflowInput({ name: "Healthy" }));
    const run = workflowRun();
    const newer = workflowRun({ id: "newer", startedAt: "2026-12-19T00:00:00.000Z" });
    await store.writeRun(broken.id, run, broken.createdAt);
    await store.writeRun(broken.id, newer, broken.createdAt);
    await store.writeRun(healthy.id, run, healthy.createdAt);
    const path = join(folder(broken.id), "runs", filename(newer));
    const original = await fs.readFile(path, "utf8");
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (...args) => {
      if (args[1] === path) throw Object.assign(new Error("rewrite failed"), { code });
      return rename(...args);
    });
    await expect(store.initialize()).resolves.toBeUndefined();
    expect(await fs.readFile(path, "utf8")).toBe(original);
    expect((await store.listRuns(broken.id)).map((run) => run.status)).toEqual([
      "running",
      "failed",
    ]);
    expect((await store.listRuns(healthy.id))[0].status).toBe("failed");
  },
);
it.each([false, true])(
  "prunes the oldest other file on the 201st run, including a backdated new run: %s",
  async (backdated) => {
    const saved = await store.create(workflowInput());
    const directory = join(folder(saved.id), "runs");
    await fs.mkdir(directory);
    const runs = Array.from({ length: 200 }, (_, index) =>
      workflowRun({
        id: `run-${index}`,
        startedAt: new Date(Date.parse(workflowDate) + index * 1000).toISOString(),
      }),
    );
    await Promise.all(
      runs.map((run) => fs.writeFile(join(directory, filename(run)), JSON.stringify(run))),
    );
    const newRun = workflowRun({
      id: "new-run",
      startedAt: backdated ? "2026-01-01T00:00:00.000Z" : "2026-12-19T00:00:00.000Z",
    });
    await store.writeRun(saved.id, newRun, saved.createdAt);
    const names = await fs.readdir(directory);
    expect(names).toHaveLength(200);
    expect(names).not.toContain(filename(runs[0]));
    expect(names).toContain(filename(newRun));
    newRun.steps[0].status = "running";
    await store.writeRun(saved.id, newRun, saved.createdAt);
    expect((await store.listRuns(saved.id)).find((run) => run.id === newRun.id)).toEqual(newRun);
    expect(await fs.readdir(directory)).toHaveLength(200);
  },
);
it("bounds history reads to 10 MiB newest first, counting invalid files toward the budget", async () => {
  const saved = await store.create(workflowInput());
  const directory = join(folder(saved.id), "runs");
  await fs.mkdir(directory);
  const size = 1024 * 1024;
  const runs = Array.from({ length: 12 }, (_, index) =>
    workflowRun({
      id: `run-${index}`,
      startedAt: new Date(Date.parse(workflowDate) + index * 1000).toISOString(),
    }),
  );
  await Promise.all(
    runs.map((run, index) =>
      fs.writeFile(
        join(directory, filename(run)),
        (index === 10 ? "{" : JSON.stringify(run)).padEnd(size, " "),
      ),
    ),
  );
  const open = fs.open.bind(fs);
  let total = 0;
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    const read = handle.read.bind(handle);
    vi.spyOn(handle, "read").mockImplementation((async (...args: Parameters<typeof read>) => {
      const result = await read(...args);
      total += result.bytesRead;
      return result;
    }) as typeof handle.read);
    return handle;
  });
  expect(await store.listRuns(saved.id)).toEqual(
    runs
      .slice(3)
      .reverse()
      .filter((run) => run.id !== "run-10"),
  );
  expect(total).toBe(9 * size);
  expect(total).toBeLessThanOrEqual(MAX_RUNS_BYTES);
  expect(fs.open).toHaveBeenCalledTimes(9);
});
it("recovers only the newest five files and leaves an older running record unchanged", async () => {
  const saved = await store.create(workflowInput());
  const runs = Array.from({ length: 6 }, (_, index) =>
    workflowRun({
      id: `run-${index}`,
      startedAt: new Date(Date.parse(workflowDate) + index * 1000).toISOString(),
    }),
  );
  for (const run of runs) await store.writeRun(saved.id, run, saved.createdAt);
  const oldest = join(folder(saved.id), "runs", filename(runs[0]));
  const original = await fs.readFile(oldest, "utf8");
  const open = vi.spyOn(fs, "open");
  await store.initialize();
  expect(open).toHaveBeenCalledTimes(5);
  expect(await fs.readFile(oldest, "utf8")).toBe(original);
  expect((await store.listRuns(saved.id)).map((run) => run.status)).toEqual([
    "failed",
    "failed",
    "failed",
    "failed",
    "failed",
    "running",
  ]);
});
it("refuses deleting a running workflow within the same queue and allows deletion after it finishes", async () => {
  const saved = await store.create(workflowInput());
  const gate = deferred();
  const started = deferred();
  const write = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
    started.resolve();
    await gate.promise;
    return write(...args);
  });
  const saving = store.writeRun(saved.id, workflowRun(), saved.createdAt);
  await started.promise;
  const deleting = store.delete(saved.id);
  running.add(saved.id);
  gate.resolve();
  await saving;
  await expect(deleting).rejects.toMatchObject({ code: "busy" });
  expect(await store.get(saved.id)).toEqual(saved);
  running.delete(saved.id);
  await store.delete(saved.id);
  expect(await store.get(saved.id)).toBeUndefined();
});
it("refuses missing/replaced workflows and invalid ids without recreating folders", async () => {
  const saved = await store.create(workflowInput());
  expect(await store.writeRun(saved.id, workflowRun(), workflowDate)).toBe(false);
  await store.delete(saved.id);
  expect(await store.writeRun(saved.id, workflowRun(), saved.createdAt)).toBe(false);
  for (const id of [null, "../bad", "", "a/b"]) {
    await expect(store.listRuns(id)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.writeRun(id, workflowRun(), saved.createdAt)).rejects.toMatchObject({
      code: "invalid",
    });
  }
  expect(await fs.readdir(join(root, "workflows"))).toEqual([]);
});
it("retains the previous run after an atomic replacement fails", async () => {
  const saved = await store.create(workflowInput());
  const run = workflowRun();
  await store.writeRun(saved.id, run, saved.createdAt);
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk"));
  await expect(
    store.writeRun(
      saved.id,
      {
        ...run,
        steps: run.steps.map((step, index) => (index ? step : { ...step, status: "running" })),
      },
      saved.createdAt,
    ),
  ).rejects.toThrow();
  expect(await store.listRuns(saved.id)).toEqual([run]);
  expect(await fs.readdir(join(root, "workflows"))).toEqual([saved.id]);
});
it("stores maximum replies verbatim and rejects unknown fields and inconsistent run states", async () => {
  const saved = await store.create(workflowInput());
  const run = workflowRun({
    status: "done",
    finishedAt: workflowDate,
    steps: [
      {
        stepId: "one",
        agentId: "ada",
        prompt: "Prompt",
        status: "done",
        response: " ".repeat(MAX_REPLY_TEXT),
        sessionId: "session-one",
      },
    ],
  });
  await store.writeRun(saved.id, run, saved.createdAt);
  expect(await store.listRuns(saved.id)).toEqual([run]);
  for (const bad of [
    { ...run, extra: true },
    { ...run, finishedAt: undefined },
    { ...run, status: "running" as const },
    { ...run, steps: [{ ...run.steps[0], response: "x".repeat(MAX_REPLY_TEXT + 1) }] },
    { ...run, steps: [run.steps[0], run.steps[0]] },
  ]) {
    await expect(store.writeRun(saved.id, bad, saved.createdAt)).rejects.toMatchObject({
      code: "invalid",
    });
  }
});
it("runs through the real store with fake sessions and protects deletion throughout the run", async () => {
  let engine!: ReturnType<typeof createWorkflowRunner>;
  store = new WorkflowFileStore(
    root,
    async () => true,
    async () => true,
    (id) => engine.isRunning(id),
  );
  engine = createWorkflowRunner({
    workflows: store,
    agents: { get: async () => savedAgent() },
    projects: { get: async () => undefined },
    runner: { send: async () => ({ sessionId: "normal-session" }) },
  });
  const saved = await store.create(workflowInput());
  try {
    await engine.run(saved.id);
    await expect(store.delete(saved.id)).rejects.toMatchObject({ code: "busy" });
    await vi.waitFor(async () =>
      expect((await store.listRuns(saved.id))[0].steps[0].sessionId).toBe("normal-session"),
    );
    await engine.stop();
    expect((await store.listRuns(saved.id))[0]).toMatchObject({
      status: "failed",
      steps: [{ status: "failed", sessionId: "normal-session" }],
    });
    await store.delete(saved.id);
  } finally {
    await engine.stop();
  }
});

it.each([false, true])(
  "uses the normal session runner and files with fake CLI processes, timeout: %s",
  async (timeout) => {
    vi.useFakeTimers();
    vi.setSystemTime(workflowDate);
    const agent = savedAgent({ backend: { id: "claude", model: "fixture-model" } });
    const agents = {
      get: async () => agent,
      list: async () => [agent],
      readMemory: async () => ({ text: "", overLimit: false }),
      claimCodexModelNotice: async () => false,
      appendMemory: async () => "added" as const,
    };
    const projects = { get: async () => undefined, list: async () => [] };
    const sessions = new SessionFileStore(root);
    await sessions.initialize();
    const claude = claudeFixture();
    const codex = codexFixture();
    const gemini = geminiFixture();
    const children = sessionSpawnFixture();
    vi.spyOn(claude.cli, "status").mockResolvedValue({
      installed: true,
      signedIn: true,
      tokenSaved: false,
    });
    const runner = createSessionRunner({
      agents,
      projects,
      sessions,
      claudeCli: claude.cli,
      codexCli: codex.cli,
      geminiCli: gemini.cli,
      workspace: await sessions.ensureWorkspace(),
      spawn: children.start,
      kill: vi.fn<typeof process.kill>(() => true),
    });
    const engine = createWorkflowRunner({ workflows: store, agents, projects, runner });
    const saved = await store.create(
      workflowInput({
        steps: ["one", "two", "three"].map((id) =>
          workflowStep({ id, prompt: "Review {{output}}" }),
        ),
      }),
    );
    try {
      await engine.run(saved.id);
      await vi.waitFor(() => expect(children.start).toHaveBeenCalledOnce(), { interval: 1 });
      if (timeout) {
        await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS - 1000);
        expect(engine.isRunning(saved.id)).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false), { interval: 1 });
        expect((await store.listRuns(saved.id))[0]).toMatchObject({
          status: "failed",
          steps: [
            { status: "failed", error: S.schedules.reasons.timeout, sessionId: expect.any(String) },
            { status: "cancelled" },
            { status: "cancelled" },
          ],
        });
        expect(await sessions.list()).toHaveLength(1);
      } else {
        for (let index = 0; index < 3; index++) {
          await vi.waitFor(() => expect(children.start).toHaveBeenCalledTimes(index + 1), {
            interval: 1,
          });
          children.line({ type: "result", subtype: "success", result: `Reply ${index + 1}` });
        }
        await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false), { interval: 1 });
        const [run] = await store.listRuns(saved.id);
        expect(run.status).toBe("done");
        expect(await sessions.list()).toHaveLength(3);
        expect(new Set(run.steps.map((step) => step.sessionId)).size).toBe(3);
        for (const [index, step] of run.steps.entries()) {
          const session = await sessions.get(step.sessionId!);
          expect(session.title).toContain(`step ${index + 1} of 3`);
          expect(await sessions.trace(step.sessionId!)).toMatchObject({
            sessionId: step.sessionId,
            end: { reason: "finished" },
            steps: expect.arrayContaining([expect.objectContaining({ kind: "model" })]),
          });
          expect(session.messages.map((message) => message.text)).toEqual([
            index ? `Review Reply ${index}` : "Review ",
            `Reply ${index + 1}`,
          ]);
        }
      }
    } finally {
      runner.stopAll();
      await engine.stop();
    }
  },
);

it("leaves paused files byte-for-byte unchanged through quit and restart, resumes their snapshot and permits deleting after Stop", async () => {
  const saved = await store.create(
    workflowInput({
      steps: [
        workflowStep({ pauseForReview: true, prompt: "Start" }),
        workflowStep({ id: "two", pauseForReview: true, prompt: "Next {{output}}" }),
        workflowStep({ id: "three", prompt: "Finish {{output}}" }),
      ],
    }),
  );
  const send = vi.fn<Parameters<typeof createWorkflowRunner>[0]["runner"]["send"]>(
    async (_id, _input, emit) => {
      emit({
        type: "done",
        sessionId: "session-one",
        message: { id: "reply", role: "agent", text: "  Saved\nreply  ", createdAt: workflowDate },
      });
      return { sessionId: "session-one" };
    },
  );
  const options = {
    runner: { send },
    agents: { get: async () => savedAgent() },
    projects: { get: async () => undefined },
  };
  const first = createWorkflowRunner({ workflows: store, ...options });
  let second: ReturnType<typeof createWorkflowRunner> | undefined;
  try {
    await first.run(saved.id);
    await vi.waitFor(() => expect(first.isRunning(saved.id)).toBe(false));
    const [paused] = await store.listRuns(saved.id);
    expect(paused.status).toBe("paused");
    const path = join(folder(saved.id), "runs", filename(paused));
    const original = await fs.readFile(path, "utf8");
    await first.stop();
    expect(await fs.readFile(path, "utf8")).toBe(original);
    await store.update(
      saved.id,
      workflowInput({ steps: [workflowStep({ agentId: "changed-agent", prompt: "Edited" })] }),
    );
    const workflowJson = await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2027-12-18T12:00:00.000Z");
    const restarted = new WorkflowFileStore(
      root,
      async () => true,
      async () => true,
      (id) => second?.isRunning(id) ?? false,
    );
    await restarted.initialize();
    expect(await fs.readFile(path, "utf8")).toBe(original);
    second = createWorkflowRunner({ workflows: restarted, ...options });
    expect(await second.run(saved.id)).toEqual({ ok: false, reason: "alreadyRunning" });
    await expect(restarted.delete(saved.id)).rejects.toMatchObject({ code: "busy" });
    expect(await second.continue(saved.id, paused.id)).toEqual({ ok: true });
    await vi.waitFor(() => expect(second!.isRunning(saved.id)).toBe(false));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][1]).toMatchObject({ agentId: "ada", text: "Next   Saved\nreply  " });
    const [resumed] = await restarted.listRuns(saved.id);
    expect(resumed).toMatchObject({
      id: paused.id,
      status: "paused",
      steps: [{ status: "done" }, { status: "done", pauseForReview: true }, { status: "pending" }],
    });
    await expect(restarted.delete(saved.id)).rejects.toMatchObject({ code: "busy" });
    const stoppedAt = new Date().toISOString();
    expect(await second.stopRun(saved.id, paused.id)).toEqual({ ok: true });
    expect((await restarted.listRuns(saved.id))[0]).toMatchObject({
      status: "stopped",
      finishedAt: stoppedAt,
      steps: [{ status: "done" }, { status: "done" }, { status: "cancelled" }],
    });
    expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([filename(paused)]);
    expect(await fs.readFile(join(folder(saved.id), "workflow.json"), "utf8")).toBe(workflowJson);
    await restarted.delete(saved.id);
    expect(await restarted.get(saved.id)).toBeUndefined();
  } finally {
    await first.stop();
    await second?.stop();
  }
});
it("checks a queued paused write before deleting and ignores older paused history", async () => {
  const saved = await store.create(workflowInput());
  const paused = pausedWorkflowRun();
  const gate = deferred();
  const writing = deferred();
  const write = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
    writing.resolve();
    await gate.promise;
    return write(...args);
  });
  const saving = store.writeRun(saved.id, paused, saved.createdAt);
  await writing.promise;
  const deleting = store.delete(saved.id);
  gate.resolve();
  await saving;
  await expect(deleting).rejects.toMatchObject({ code: "busy" });
  await store.writeRun(
    saved.id,
    workflowRun({
      id: "newest",
      startedAt: "2026-12-19T00:00:00.000Z",
      status: "done",
      finishedAt: workflowDate,
      steps: [paused.steps[0]],
    }),
    saved.createdAt,
  );
  await store.delete(saved.id);
  expect(await store.get(saved.id)).toBeUndefined();
});
it.each(["continue", "stopRun"] as const)(
  "refuses %s if the workflow is replaced after reading the paused run",
  async (method) => {
    const saved = await store.create(workflowInput());
    const paused = pausedWorkflowRun();
    await store.writeRun(saved.id, paused, saved.createdAt);
    const latestRun = store.latestRun.bind(store);
    vi.spyOn(store, "latestRun").mockImplementationOnce(async (id) => {
      const run = await latestRun(id);
      await fs.rm(folder(saved.id), { recursive: true });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime("2027-01-01T00:00:00.000Z");
      const replacement = await store.create(workflowInput());
      expect(replacement.id).toBe(saved.id);
      expect(replacement.createdAt).not.toBe(saved.createdAt);
      return run;
    });
    const send = vi.fn();
    const engine = createWorkflowRunner({
      workflows: store,
      runner: { send },
      agents: { get: vi.fn() },
      projects: { get: vi.fn() },
    });
    try {
      expect(await engine[method](saved.id, paused.id)).toEqual({ ok: false, reason: "notFound" });
      expect(send).not.toHaveBeenCalled();
      expect(await store.listRuns(saved.id)).toEqual([]);
      expect(await fs.readdir(folder(saved.id))).toEqual(["workflow.json"]);
    } finally {
      await engine.stop();
    }
  },
);

it("reads only the newest five files for the latest run and keeps the per-file cap", async () => {
  const saved = await store.create(workflowInput());
  expect(await store.latestRun(saved.id)).toBeUndefined();
  const runs = Array.from({ length: 6 }, (_, index) =>
    workflowRun({
      id: `run-${index}`,
      startedAt: new Date(Date.parse(workflowDate) + index * 1000).toISOString(),
    }),
  );
  for (const run of runs) await store.writeRun(saved.id, run, saved.createdAt);
  const open = vi.spyOn(fs, "open");
  expect(await store.latestRun(saved.id)).toEqual(runs[5]);
  expect(open).toHaveBeenCalledTimes(5);
  open.mockRestore();
  const path = join(folder(saved.id), "runs", filename(runs[5]));
  const oversized = await fs.open(path, "w");
  await oversized.truncate(32 * 1024 * 1024 + 1);
  await oversized.close();
  const cappedOpen = vi.spyOn(fs, "open");
  expect(await store.latestRun(saved.id)).toEqual(runs[4]);
  expect(cappedOpen).toHaveBeenCalledTimes(4);
  expect(cappedOpen.mock.calls.some(([name]) => name === path)).toBe(false);
  for (const run of runs.slice(1))
    await fs.writeFile(join(folder(saved.id), "runs", filename(run)), "{");
  expect(await store.latestRun(saved.id)).toBeUndefined();
  await expect(store.latestRun("../bad")).rejects.toMatchObject({ code: "invalid" });
});

it("finds a paused run above the history budget, blocks Run and Delete, and continues it", async () => {
  const saved = await store.create(workflowInput());
  const paused = pausedWorkflowRun();
  paused.steps = [
    ...Array.from({ length: 10 }, (_, index) => ({
      ...paused.steps[0],
      stepId: `step-${index}`,
      response: "\u0000".repeat(MAX_REPLY_TEXT),
    })),
    { ...paused.steps[1], prompt: "Finish" },
  ];
  await store.writeRun(saved.id, paused, saved.createdAt);
  expect((await fs.stat(join(folder(saved.id), "runs", filename(paused)))).size).toBeGreaterThan(
    MAX_RUNS_BYTES,
  );
  expect(await store.listRuns(saved.id)).toEqual([]);
  expect(await store.latestRun(saved.id)).toEqual(paused);
  const send = vi.fn<Parameters<typeof createWorkflowRunner>[0]["runner"]["send"]>(
    async (_id, _input, emit) => {
      emit({
        type: "done",
        sessionId: "last-session",
        message: { id: "reply", role: "agent", text: "Finished", createdAt: workflowDate },
      });
      return { sessionId: "last-session" };
    },
  );
  const engine = createWorkflowRunner({
    workflows: store,
    runner: { send },
    agents: { get: async () => savedAgent() },
    projects: { get: vi.fn() },
  });
  try {
    expect(await engine.run(saved.id)).toEqual({ ok: false, reason: "alreadyRunning" });
    await expect(store.delete(saved.id)).rejects.toMatchObject({ code: "busy" });
    expect(await engine.continue(saved.id, paused.id)).toEqual({ ok: true });
    await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false));
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1]).toMatchObject({ text: "Finish" });
    expect(await store.latestRun(saved.id)).toMatchObject({ id: paused.id, status: "done" });
  } finally {
    await engine.stop();
  }
});

it("keeps a new run newest when the clock goes backwards, then pauses and continues it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-01-01T00:00:00.000Z");
  const saved = await store.create(
    workflowInput({
      steps: [workflowStep({ prompt: "Start", pauseForReview: true }), workflowStep({ id: "two" })],
    }),
  );
  const previous = workflowRun({
    status: "done",
    finishedAt: workflowDate,
    steps: [pausedWorkflowRun().steps[0]],
  });
  await store.writeRun(saved.id, previous, saved.createdAt);
  const send = vi.fn<Parameters<typeof createWorkflowRunner>[0]["runner"]["send"]>(
    async (_id, _input, emit) => {
      emit({
        type: "done",
        sessionId: "new-session",
        message: { id: "reply", role: "agent", text: "New reply", createdAt: workflowDate },
      });
      return { sessionId: "new-session" };
    },
  );
  const engine = createWorkflowRunner({
    workflows: store,
    runner: { send },
    agents: { get: async () => savedAgent() },
    projects: { get: vi.fn() },
  });
  try {
    const result = await engine.run(saved.id);
    expect(result).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false));
    const [paused, older] = await store.listRuns(saved.id);
    expect(paused).toMatchObject({ status: "paused", startedAt: "2026-12-18T12:00:00.001Z" });
    expect(older).toEqual(previous);
    expect(await store.latestRun(saved.id)).toEqual(paused);
    expect(await engine.continue(saved.id, paused.id)).toEqual({ ok: true });
    await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false));
    expect((await store.listRuns(saved.id))[0]).toMatchObject({ id: paused.id, status: "done" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][1]).toMatchObject({ text: "Review New reply" });
  } finally {
    await engine.stop();
  }
});

it.each(["continue", "stopRun"] as const)(
  "leaves the run paused on disk when quit interrupts %s after the latest read",
  async (method) => {
    const saved = await store.create(workflowInput());
    const paused = pausedWorkflowRun();
    await store.writeRun(saved.id, paused, saved.createdAt);
    const path = join(folder(saved.id), "runs", filename(paused));
    const original = await fs.readFile(path, "utf8");
    const read = deferred();
    const release = deferred();
    const latestRun = store.latestRun.bind(store);
    vi.spyOn(store, "latestRun").mockImplementationOnce(async (id) => {
      const latest = await latestRun(id);
      read.resolve();
      await release.promise;
      return latest;
    });
    const write = vi.spyOn(store, "writeRun");
    const send = vi.fn();
    const engine = createWorkflowRunner({
      workflows: store,
      runner: { send },
      agents: { get: vi.fn() },
      projects: { get: vi.fn() },
    });
    try {
      const reviewing = engine[method](saved.id, paused.id);
      await read.promise;
      const quitting = engine.stop();
      release.resolve();
      expect(await reviewing).toEqual({ ok: false, reason: "notRunning" });
      await quitting;
      expect(write).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(await fs.readFile(path, "utf8")).toBe(original);
    } finally {
      release.resolve();
      await engine.stop();
    }
  },
);

it.each(["latest read", "running write"])(
  "protects a paused workflow from Delete racing Continue at the %s",
  async (stage) => {
    let engine!: ReturnType<typeof createWorkflowRunner>;
    store = new WorkflowFileStore(
      root,
      async () => true,
      async () => true,
      (id) => engine.isRunning(id),
    );
    const saved = await store.create(workflowInput());
    const paused = pausedWorkflowRun();
    await store.writeRun(saved.id, paused, saved.createdAt);
    const waiting = deferred();
    const release = deferred();
    if (stage === "latest read") {
      const latestRun = store.latestRun.bind(store);
      vi.spyOn(store, "latestRun").mockImplementationOnce(async (id) => {
        const latest = await latestRun(id);
        waiting.resolve();
        await release.promise;
        return latest;
      });
    } else {
      const writeRun = store.writeRun.bind(store);
      vi.spyOn(store, "writeRun").mockImplementationOnce(async (...args) => {
        waiting.resolve();
        await release.promise;
        return writeRun(...args);
      });
    }
    const send = vi.fn(async () => ({ sessionId: "resumed-session" }));
    engine = createWorkflowRunner({
      workflows: store,
      runner: { send },
      agents: { get: async () => savedAgent() },
      projects: { get: vi.fn() },
    });
    try {
      const continuing = engine.continue(saved.id, paused.id);
      await waiting.promise;
      await expect(store.delete(saved.id)).rejects.toMatchObject({ code: "busy" });
      release.resolve();
      expect(await continuing).toEqual({ ok: true });
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      await expect(store.delete(saved.id)).rejects.toMatchObject({ code: "busy" });
      expect(await store.get(saved.id)).toEqual(saved);
      expect(await store.latestRun(saved.id)).toMatchObject({ id: paused.id, status: "running" });
      await engine.stop();
      await store.delete(saved.id);
      expect(await store.get(saved.id)).toBeUndefined();
      expect(await store.latestRun(saved.id)).toBeUndefined();
      expect(await fs.readdir(join(root, "workflows"))).toEqual([]);
    } finally {
      release.resolve();
      await engine.stop();
    }
  },
);

it("recovers the active step after skipped steps and retains conditions and route results", async () => {
  const saved = await store.create(workflowInput());
  const run = workflowRun();
  run.steps[0] = {
    ...run.steps[0],
    status: "done",
    sessionId: "session-one",
    response: "Approved",
  };
  run.steps[1] = {
    ...run.steps[1],
    status: "skipped",
    route: "match",
    condition: workflowCondition({ onMatch: "three" }),
  };
  run.steps[2] = { ...run.steps[2], status: "running", sessionId: "session-three" };
  run.steps.push({ stepId: "four", agentId: "ada", prompt: "Later", status: "pending" });
  await store.writeRun(saved.id, run, saved.createdAt);
  await store.initialize();
  const recovered = (await store.listRuns(saved.id))[0];
  expect(recovered.steps.slice(0, 2)).toEqual(run.steps.slice(0, 2));
  expect(recovered).toMatchObject({
    status: "failed",
    steps: [
      { status: "done" },
      { status: "skipped" },
      {
        status: "failed",
        sessionId: "session-three",
        error: S.workflows.runErrors.closedDuringRun,
      },
      { status: "cancelled" },
    ],
  });
});
it("persists branching through the real store, keeps a paused snapshot at restart and ends after Continue", async () => {
  const saved = await store.create(
    workflowInput({
      steps: [
        workflowStep({ id: "one" }),
        workflowStep({ id: "two", condition: workflowCondition({ onMatch: "three" }) }),
        workflowStep({ id: "three", pauseForReview: true }),
        workflowStep({ id: "four", condition: workflowCondition() }),
      ],
    }),
  );
  const send = vi.fn<Parameters<typeof createWorkflowRunner>[0]["runner"]["send"]>(
    async (_id, _input, emit) => {
      emit({
        type: "done",
        sessionId: "saved-session",
        message: { id: "reply", role: "agent", text: "Approved", createdAt: workflowDate },
      });
      return { sessionId: "saved-session" };
    },
  );
  const options = {
    runner: { send },
    agents: { get: async () => savedAgent() },
    projects: { get: async () => undefined },
  };
  const first = createWorkflowRunner({ workflows: store, ...options });
  let second: ReturnType<typeof createWorkflowRunner> | undefined;
  try {
    await first.run(saved.id);
    await vi.waitFor(() => expect(first.isRunning(saved.id)).toBe(false));
    const paused = (await store.listRuns(saved.id))[0];
    expect(paused.status).toBe("paused");
    expect(paused.steps.map((step) => step.status)).toEqual(["done", "skipped", "done", "pending"]);
    expect(send).toHaveBeenCalledTimes(2);
    await first.stop();
    const path = join(folder(saved.id), "runs", filename(paused));
    const original = await fs.readFile(path, "utf8");
    const restarted = new WorkflowFileStore(
      root,
      async () => true,
      async () => true,
      () => false,
    );
    await restarted.initialize();
    expect(await fs.readFile(path, "utf8")).toBe(original);
    await restarted.update(saved.id, workflowInput());
    second = createWorkflowRunner({ workflows: restarted, ...options });
    await second.continue(saved.id, paused.id);
    await vi.waitFor(() => expect(second!.isRunning(saved.id)).toBe(false));
    const done = (await restarted.listRuns(saved.id))[0];
    expect(done.status).toBe("done");
    expect(done.steps.map((step) => step.status)).toEqual(["done", "skipped", "done", "skipped"]);
    expect(done.steps[3]).toMatchObject({ condition: saved.steps[3].condition, route: "match" });
    expect(send).toHaveBeenCalledTimes(2);
    await restarted.initialize();
    expect((await restarted.listRuns(saved.id))[0]).toEqual(done);
  } finally {
    await first.stop();
    await second?.stop();
  }
});

it("recovers every running parallel member and cancels pending steps in the same run file", async () => {
  const saved = await store.create(workflowInput());
  const run = workflowRun();
  run.steps[0].parallel = true;
  run.steps[1].parallel = true;
  for (const [index, step] of run.steps.entries()) {
    step.status = "running";
    step.sessionId = `session-${index}`;
  }
  run.steps.push({ stepId: "four", agentId: "ada", prompt: "Next", status: "pending" });
  await store.writeRun(saved.id, run, saved.createdAt);
  await store.initialize();
  const recovered = await store.latestRun(saved.id);
  expect(recovered).toMatchObject({ status: "failed", finishedAt: expect.any(String) });
  expect(recovered?.steps.slice(0, 3)).toEqual(
    run.steps
      .slice(0, 3)
      .map((step) => ({ ...step, status: "failed", error: S.workflows.runErrors.closedDuringRun })),
  );
  expect(recovered?.steps[3].status).toBe("cancelled");
  expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([filename(run)]);
  await store.initialize();
  expect(await store.latestRun(saved.id)).toEqual(recovered);
});
it("saves parallel sessions through the real stores and cancels only group peers on failure", async () => {
  const agent = savedAgent({ backend: { id: "claude", model: "fixture-model" } });
  const agents = {
    get: async () => agent,
    list: async () => [agent],
    readMemory: async () => ({ text: "", overLimit: false }),
    claimCodexModelNotice: async () => false,
    appendMemory: async () => "added" as const,
  };
  const projects = { get: async () => undefined, list: async () => [] };
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const claude = claudeFixture();
  const codex = codexFixture();
  const gemini = geminiFixture();
  const children = sessionSpawnFixture();
  vi.spyOn(claude.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  const kill = vi.fn<typeof process.kill>(() => true);
  const runner = createSessionRunner({
    agents,
    projects,
    sessions,
    claudeCli: claude.cli,
    codexCli: codex.cli,
    geminiCli: gemini.cli,
    workspace: await sessions.ensureWorkspace(),
    spawn: children.start,
    kill,
  });
  const engine = createWorkflowRunner({ workflows: store, agents, projects, runner });
  const saved = await store.create(
    workflowInput({
      steps: [
        workflowStep({ parallel: true }),
        workflowStep({ id: "two" }),
        workflowStep({ id: "three" }),
      ],
    }),
  );
  try {
    await engine.run(saved.id);
    await vi.waitFor(() => expect(children.start).toHaveBeenCalledTimes(2));
    children.line({ type: "result", subtype: "error" }, 1);
    await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false));
    const run = (await store.latestRun(saved.id))!;
    expect(run.steps.map((step) => step.status)).toEqual(["cancelled", "failed", "cancelled"]);
    expect(run.steps[0].error).toBe("Cancelled because step 2 failed.");
    expect(await sessions.list()).toHaveLength(2);
    expect(run.steps[0].sessionId).not.toBe(run.steps[1].sessionId);
    expect(kill).toHaveBeenCalledWith(-children.children[0].pid!, "SIGKILL");
    for (const [index, step] of run.steps.slice(0, 2).entries())
      expect((await sessions.get(step.sessionId!)).title).toContain(`step ${index + 1} of 3`);
  } finally {
    runner.stopAll();
    await engine.stop();
  }
});
