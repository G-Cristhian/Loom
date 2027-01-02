import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { SettingsFileStore } from "../src/settings-files.js";
import { buildExport, parseImport } from "../src/agents/agent-transfer.js";
import { effectiveRules, type GuardrailRule } from "../src/guardrails/guardrails.js";
import { HeldStore } from "../src/guardrails/held-store.js";
import { S } from "../src/strings.js";
import { draft, fakeKeychain } from "./agent-fixtures.js";
import { scheduleDate } from "./schedule-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-guardrails-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
const rule: GuardrailRule = {
  id: "rule",
  name: "Private",
  type: "phrase",
  pattern: "private",
  action: "hold",
  enabled: true,
};

it("loads old agents and settings, saves rules across restarts, and transfers agent rules", async () => {
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const old = await agents.save(draft());
  const settings = new SettingsFileStore(root);
  await settings.initialize();
  expect(old.guardrails).toBeUndefined();
  expect(settings.current.guardrails).toBeUndefined();
  const agent = await agents.save({
    ...draft(),
    id: old.id,
    createdAt: old.createdAt,
    hasApiKey: old.hasApiKey,
    guardrails: [rule],
  });
  await settings.setGuardrails([{ ...rule, id: "global", action: "flag" }]);
  const restarted = new SettingsFileStore(root);
  await restarted.initialize();
  const reread = await agents.get(agent.id);
  expect(reread?.guardrails).toEqual([rule]);
  expect(effectiveRules(reread!, restarted.current).map((item) => item.id)).toEqual([
    "global",
    "rule",
  ]);
  const { file } = buildExport([reread!], [], [], scheduleDate);
  expect(parseImport(JSON.stringify(file), root)).toEqual({ ok: true, plan: file });
  expect(file.agents[0].agent.guardrails).toEqual([rule]);
  await expect(
    settings.setGuardrails([{ ...rule, type: "regex", pattern: "(a+)+" }]),
  ).rejects.toMatchObject({ code: "invalid" });
  await expect(
    agents.save({
      ...draft("Invalid"),
      guardrails: [{ ...rule, type: "regex", pattern: "(a+)+" }],
    }),
  ).rejects.toMatchObject({ code: "invalid" });
});

it("persists held items, serializes concurrent approvals, and discards without delivery", async () => {
  const first = new HeldStore(root);
  await first.initialize();
  const input = {
    agentId: "ada",
    agentName: "Ada",
    source: "Workflow",
    createdAt: scheduleDate,
    response: "private",
    rules: ["Private"],
  };
  const item = await first.add(input);
  const restart = new HeldStore(root);
  await restart.initialize();
  expect(await restart.list()).toMatchObject([input]);
  const deliver = vi.fn(async () => undefined);
  expect(await restart.approve(item.id, deliver)).toEqual({ ok: true });
  expect(await restart.list()).toEqual([]);
  expect(deliver).not.toHaveBeenCalled();
  const discard = await restart.add(input);
  await restart.discard(discard.id);
  expect(await restart.list()).toEqual([]);
  expect(deliver).not.toHaveBeenCalled();
});

it("retries a known failed delivery after restart", async () => {
  const store = new HeldStore(root);
  await store.initialize();
  const item = await store.add({
    agentId: "ada",
    agentName: "Ada",
    source: "Schedule",
    createdAt: scheduleDate,
    response: "private",
    rules: ["Private"],
    schedule: {
      id: "schedule",
      name: "Schedule",
      agentId: "ada",
      prompt: "Run",
      enabled: true,
      trigger: { kind: "interval", every: 1, unit: "days" },
      createdAt: scheduleDate,
      updatedAt: scheduleDate,
      output: { file: "out.md" },
    },
  });
  const deliver = vi.fn(async () => "File could not be written");
  expect(await store.approve(item.id, deliver)).toEqual({
    ok: false,
    error: "File could not be written",
  });
  const restart = new HeldStore(root);
  await restart.initialize();
  expect(await restart.approve(item.id, deliver)).toEqual({
    ok: false,
    error: "File could not be written",
  });
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(await restart.list()).toHaveLength(1);
});

it.each(["approved", "discarded"] as const)(
  "records %s decisions in the session trace",
  async (outcome) => {
    const { SessionFileStore } = await import("../src/session-files.js");
    const { normalizeTrace, traceExportLines } = await import("../src/sessions/session-trace.js");
    const sessions = new SessionFileStore(root);
    await sessions.initialize();
    const session = await sessions.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      text: "Question",
    });
    await sessions.writeTrace(session.id, {
      version: 1,
      sessionId: session.id,
      startedAt: scheduleDate,
      end: { reason: "finished" },
      steps: [],
    });
    const held = new HeldStore(root, sessions);
    await held.initialize();
    const item = await held.add({
      agentId: "ada",
      agentName: "Ada",
      source: "Workflow",
      createdAt: scheduleDate,
      response: "private",
      rules: ["Private"],
      sessionId: session.id,
    });
    if (outcome === "approved") await held.approve(item.id, async () => undefined);
    else await held.discard(item.id);
    const trace = await sessions.trace(session.id);
    expect(trace?.steps).toContainEqual(
      expect.objectContaining({ kind: "guardrail", action: "hold", outcome, rules: ["Private"] }),
    );
    expect(traceExportLines(trace!).join(" ")).toContain("Guardrail");
    expect(() =>
      normalizeTrace({
        ...trace,
        steps: [{ kind: "guardrail", startedAt: scheduleDate, rules: [], action: "hold", outcome }],
      }),
    ).toThrow();
  },
);

it("serializes simultaneous approvals and leaves discarded destinations untouched", async () => {
  const store = new HeldStore(root);
  await store.initialize();
  const input = {
    agentId: "ada",
    agentName: "Ada",
    source: "Schedule",
    createdAt: scheduleDate,
    response: "private",
    rules: ["Private"],
    schedule: {
      id: "schedule",
      name: "Schedule",
      agentId: "ada",
      prompt: "Run",
      enabled: true,
      trigger: { kind: "interval" as const, every: 1, unit: "days" as const },
      createdAt: scheduleDate,
      updatedAt: scheduleDate,
      output: { notify: true },
    },
  };
  const item = await store.add(input);
  const deliver = vi.fn(async () => undefined);
  const results = await Promise.allSettled([
    store.approve(item.id, deliver),
    store.approve(item.id, deliver),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(deliver).toHaveBeenCalledOnce();
  const discarded = await store.add(input);
  await store.discard(discarded.id);
  expect(deliver).toHaveBeenCalledOnce();
  expect(await store.list()).toEqual([]);
});

it("exposes rule validation, saving, and held decisions through guarded IPC", async () => {
  const { ipcFixture } = await import("./agent-fixtures.js");
  const { registerGuardrailHandlers } = await import("../src/guardrails/guardrails-ipc.js");
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const agent = await agents.save(draft());
  const held = new HeldStore(root);
  await held.initialize();
  const f = ipcFixture({ store: agents });
  registerGuardrailHandlers(
    f.ipcMain,
    f.contents as unknown as import("electron").WebContents,
    agents,
    held,
    async () => undefined,
  );
  expect(
    await f.invoke("agents:save", {
      ...draft("Invalid"),
      guardrails: [{ ...rule, type: "regex", pattern: "(a+)+" }],
    }),
  ).toEqual({ ok: false, code: "invalid", message: expect.any(String) });
  expect(await f.invoke("guardrails:validateRegex", "(a+)+")).toEqual({
    ok: true,
    value: expect.any(String),
  });
  expect(
    await f.invoke("guardrails:saveAgentRules", agent.id, [
      { ...rule, type: "regex", pattern: "(a+)+" },
    ]),
  ).toEqual({ ok: false, code: "invalid", message: expect.any(String) });
  expect(await f.invoke("guardrails:saveAgentRules", agent.id, [rule])).toMatchObject({
    ok: true,
    value: { guardrails: [rule] },
  });
  const item = await held.add({
    agentId: agent.id,
    agentName: "Ada",
    source: "Workflow",
    createdAt: scheduleDate,
    response: "private",
    rules: ["Private"],
  });
  expect(await f.invoke("guardrails:listHeld")).toMatchObject({
    ok: true,
    value: [{ id: item.id }],
  });
  expect(await f.invoke("guardrails:approve", item.id)).toEqual({ ok: true, value: { ok: true } });
  expect(await f.invoke("guardrails:listHeld")).toEqual({ ok: true, value: [] });
});

it("keeps later deliveries waiting and never resends completed deliveries after a known error", async () => {
  const store = new HeldStore(root);
  await store.initialize();
  const item = await store.add({
    agentId: "ada",
    agentName: "Ada",
    source: "Schedule",
    createdAt: scheduleDate,
    response: "private",
    rules: ["Private"],
    schedule: {
      id: "schedule",
      name: "Schedule",
      agentId: "ada",
      prompt: "Run",
      enabled: true,
      trigger: { kind: "interval", every: 1, unit: "days" },
      createdAt: scheduleDate,
      updatedAt: scheduleDate,
      output: { file: "out.md", notify: true, webhook: { url: "https://example.com" } },
    },
  });
  const deliver = vi.fn(async (_item, kind: string) =>
    kind === "notification" ? "Notification failed" : undefined,
  );
  expect(await store.approve(item.id, deliver)).toEqual({
    ok: false,
    error: S.guardrails.deliveriesWaiting("Notification failed", "webhook"),
  });
  expect((await store.list())[0].deliveries).toEqual({
    file: "done",
    notification: "pending",
    webhook: "pending",
  });
  const retry = vi.fn(
    async (
      _item: import("../src/guardrails/held-store.js").HeldItem,
      _kind: import("../src/guardrails/held-store.js").DeliveryKind,
    ) => undefined,
  );
  expect(await store.approve(item.id, retry)).toEqual({ ok: true });
  expect(retry.mock.calls.map((args) => args[1])).toEqual(["notification", "webhook"]);
});

it("does not retry a delivery whose outcome is unknown", async () => {
  const store = new HeldStore(root);
  await store.initialize();
  const item = await store.add({
    agentId: "ada",
    agentName: "Ada",
    source: "Schedule",
    createdAt: scheduleDate,
    response: "private",
    rules: ["Private"],
    schedule: {
      id: "schedule",
      name: "Schedule",
      agentId: "ada",
      prompt: "Run",
      enabled: true,
      trigger: { kind: "interval", every: 1, unit: "days" },
      createdAt: scheduleDate,
      updatedAt: scheduleDate,
      output: { notify: true },
    },
  });
  expect(
    await store.approve(item.id, async () => {
      throw new Error("interrupted");
    }),
  ).toEqual({ ok: false, error: S.guardrails.deliveryUnknown });
  const retry = vi.fn(async () => undefined);
  expect(await store.approve(item.id, retry)).toEqual({
    ok: false,
    error: S.guardrails.deliveryUnknown,
  });
  expect(retry).not.toHaveBeenCalled();
});

it("notifies listeners after held items are added, approved, and discarded", async () => {
  const changed = vi.fn();
  const held = new HeldStore(root, undefined, changed);
  await held.initialize();
  const input = {
    agentId: "ada",
    agentName: "Ada",
    source: "Workflow",
    createdAt: scheduleDate,
    response: "private",
    rules: ["Private"],
  };
  const first = await held.add(input);
  expect(changed).toHaveBeenCalledTimes(1);
  await held.approve(first.id, async () => undefined);
  expect(changed).toHaveBeenCalledTimes(2);
  const second = await held.add(input);
  await held.discard(second.id);
  expect(changed).toHaveBeenCalledTimes(4);
});
