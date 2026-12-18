import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkflowFileStore } from "../src/workflow-files.js";
import { ipcFixture } from "./agent-fixtures.js";
import { workflowInput, workflowStep } from "./workflow-fixtures.js";

let root: string;
let store: WorkflowFileStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-workflow-ipc-"));
  store = new WorkflowFileStore(root, async (id) => id === "ada", async (id) => id === "app", () => false); await store.initialize();
});
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });
const calls: ["list" | "create" | "update" | "delete" | "run" | "listRuns", unknown[]][] = [
  ["run", ["review-workflow"]], ["listRuns", ["review-workflow"]], ["list", []], ["create", [workflowInput()]], ["update", ["review-workflow", workflowInput()]], ["delete", ["review-workflow"]],
];
it.each(["unknown", "subframe", "missing", "destroyed"])("rejects a %s sender on every workflow channel", async (kind) => {
  const f = ipcFixture({ workflows: store });
  if (kind === "unknown") Object.assign(f.event, { sender: {} });
  if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
  if (kind === "missing") Object.assign(f.event, { senderFrame: null });
  if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
  for (const [method, args] of calls) expect(await f.invoke(`workflows:${method}`, ...args)).toEqual({ ok: false, code: "invalid" });
  expect(await store.list()).toEqual([]);
});
it("rejects incorrect argument counts on every channel", async () => {
  const f = ipcFixture({ workflows: store });
  for (const [method, args] of calls) {
    expect(await f.invoke(`workflows:${method}`, ...args, "extra")).toEqual({ ok: false, code: "invalid" });
    if (args.length) expect(await f.invoke(`workflows:${method}`, ...args.slice(1))).toEqual({ ok: false, code: "invalid" });
  }
});
it("validates untrusted fields and references through main process validation", async () => {
  const f = ipcFixture({ workflows: store }); const saved = await store.create(workflowInput());
  for (const input of [null, [], {}, { ...workflowInput(), id: "spoofed" }, workflowInput({ steps: [] }),
    { ...workflowInput(), steps: [{ ...workflowStep(), pauseForReview: "true" }] },
    ...[{ agentId: "../bad" }, { projectId: "../bad" }, { agentId: "missing" }, { projectId: "missing" }, { prompt: " " }]
      .map((change) => workflowInput({ steps: [workflowStep(change)] }))]) {
    expect(await f.invoke("workflows:create", input)).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("workflows:update", saved.id, input)).toEqual({ ok: false, code: "invalid" });
  }
  expect(await f.invoke("workflows:update", "../private", workflowInput())).toEqual({ ok: false, code: "invalid" });
  expect(await f.invoke("workflows:delete", "../private")).toEqual({ ok: false, code: "invalid" });
  expect(await store.list()).toEqual([saved]);
});
it("round trips CRUD and hides filesystem errors", async () => {
  const f = ipcFixture({ workflows: store });
  expect(await f.invoke("workflows:list")).toEqual({ ok: true, value: [] });
  expect(await f.invoke("workflows:create", workflowInput())).toMatchObject({ ok: true, value: { id: "review-workflow" } });
  expect(await f.invoke("workflows:list")).toMatchObject({ ok: true, value: [{ id: "review-workflow" }] });
  expect(await f.invoke("workflows:update", "review-workflow", workflowInput({ steps: [workflowStep({ projectId: "app", pauseForReview: true })] })))
    .toMatchObject({ ok: true, value: { steps: [workflowStep({ projectId: "app", pauseForReview: true })] } });
  expect(await f.invoke("workflows:delete", "review-workflow")).toEqual({ ok: true, value: undefined });
  expect(await f.invoke("workflows:list")).toEqual({ ok: true, value: [] });
  for (const [method, args] of calls) {
    if (method === "run") continue;
    vi.spyOn(store, method).mockRejectedValueOnce(new Error("/private/path: filesystem error"));
    expect(await f.invoke(`workflows:${method}`, ...args)).toEqual({ ok: false, code: "storage" });
  }
});

it("round trips run requests and history, validates ids and reports a busy deletion", async () => {
  const run = vi.fn(async (_id: string) => ({ ok: true as const, runId: "run-one" }));
  const f = ipcFixture({ workflows: store, workflowRunner: { run } });
  const saved = await store.create(workflowInput());
  expect(await f.invoke("workflows:run", saved.id)).toEqual({ ok: true, value: { ok: true, runId: "run-one" } });
  expect(run).toHaveBeenCalledWith(saved.id);
  expect(await f.invoke("workflows:listRuns", saved.id)).toEqual({ ok: true, value: [] });
  for (const id of [null, "../private", "a/b", "", "A"]) {
    expect(await f.invoke("workflows:run", id)).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("workflows:listRuns", id)).toEqual({ ok: false, code: "invalid" });
  }
  expect(run).toHaveBeenCalledOnce();
  const guarded = new WorkflowFileStore(root, async () => true, async () => true, () => true);
  const other = ipcFixture({ workflows: guarded });
  expect(await other.invoke("workflows:delete", saved.id)).toEqual({ ok: false, code: "busy" });
});
