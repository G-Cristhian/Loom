import { expect, it } from "vitest";
import { agentDraft } from "../src/agents/agent.js";
import { buildExport, parseImport } from "../src/agents/agent-transfer.js";
import { MAX_TRANSFER_BYTES, type AgentTransfer } from "../src/agents/transfer-types.js";
import { S } from "../src/strings.js";
import { transferFile } from "./agent-transfer-fixtures.js";
import { scheduleDate } from "./schedule-fixtures.js";

it("round trips settings, seed, paths, schedules and local workflow refs without mutating the source", () => {
  const f = transferFile();
  f.agents[0].contextFiles = ["/fake/pinned/context.md"];
  f.agents[0].memory.seed = "Portable seed";
  const snapshot = structuredClone(f.agents);
  const { file } = buildExport(f.agents, f.schedules, f.workflows, scheduleDate);
  expect(file.agents[0]).toMatchObject({ ref: "a1", agent: agentDraft(f.agents[0]), contextFiles: ["/fake/pinned/context.md"] });
  expect(file.workflows[1].steps.map((step) => step.agentId)).toEqual(["a1", "a2"]);
  expect(file.workflows[1].steps.map((step) => step.id)).toEqual(["s1", "s2"]);
  expect(parseImport(JSON.stringify(file), "/fake-app-data")).toEqual({ ok: true, plan: file });
  expect(f.agents).toEqual(snapshot);
});

it("omits saved record ids, keys, key markers, memory file text, project ids, webhooks and histories", () => {
  const f = transferFile();
  const agent = { ...f.agents[0], id: "private-agent-id", hasApiKey: true, apiKey: "DO-NOT-EXPORT-KEY", imported: true as const,
    memoryFileText: "DO-NOT-EXPORT-MEMORY", sessions: ["DO-NOT-EXPORT-SESSION"] };
  const schedule = { ...f.schedules[0], agentId: agent.id, projectId: "private-project", output: {
    file: "reports/result.md", notify: true, webhook: { url: "https://secret.invalid/hook", secret: "keychain" as const },
  }, runs: ["DO-NOT-EXPORT-RUN"] };
  const workflow = { ...f.workflows[0], steps: [{ ...f.workflows[0].steps[0], agentId: agent.id, projectId: "private-project" }] };
  const { file } = buildExport([agent], [schedule], [workflow], scheduleDate);
  const text = JSON.stringify(file);
  for (const forbidden of [agent.id, schedule.id, workflow.id, "private-project", "projectId", "hasApiKey", "apiKey", "imported", "webhook", "keychain", "DO-NOT-EXPORT", "createdAt", "updatedAt", "context.md contents"]) {
    expect(text).not.toContain(forbidden);
  }
  expect(Object.keys(file.agents[0].agent)).toEqual(["identity", "backend", "harness", "skills", "memory", "tools"]);
  expect(file.agents[0].schedules[0].output).toEqual({ file: "reports/result.md", notify: true });
  expect(parseImport(text, "/fake-app-data").ok).toBe(true);
});

it("keeps custom tool header values exactly as saved", () => {
  const f = transferFile();
  f.agents[0].tools.custom = [{ id: "fetch", name: "fetch", description: "Fixture only", type: "http", url: "https://fixture.invalid", method: "GET",
    headers: [{ name: "Authorization", value: "Bearer saved-header" }] }];
  const { file } = buildExport(f.agents, [], [], scheduleDate);
  expect(parseImport(JSON.stringify(file), "/fake-app-data")).toEqual({ ok: true, plan: file });
  expect(JSON.stringify(file)).toContain("Bearer saved-header");
});

it("includes only single-agent workflows and counts every excluded workflow", () => {
  const f = transferFile();
  const result = buildExport([f.agents[0]], f.schedules, f.workflows, scheduleDate);
  expect(result.skippedWorkflows).toBe(1);
  expect(result.file.workflows.map((workflow) => workflow.name)).toEqual(["Review workflow"]);
  expect(buildExport([f.agents[1]], f.schedules, f.workflows, scheduleDate).skippedWorkflows).toBe(2);
});

const invalid: [string, (file: AgentTransfer) => void, string][] = [
  ["format", (file) => Object.assign(file, { format: "other" }), S.transfer.badFormat],
  ["version", (file) => Object.assign(file, { version: 2 }), S.transfer.badVersion],
  ["date", (file) => { file.exportedAt = "bad"; }, S.transfer.badDate],
  ["agents", (file) => Object.assign(file, { agents: {} }), S.transfer.badAgents],
  ["workflows", (file) => Object.assign(file, { workflows: null }), S.transfer.badWorkflows],
  ["agent", (file) => { file.agents[0].agent.identity.name = ""; }, S.transfer.badAgent(1)],
  ["backend", (file) => { file.agents[0].agent.backend.model = "unknown"; }, S.transfer.badAgent(1)],
  ["missing agent fields", (file) => { Reflect.deleteProperty(file.agents[0].agent, "memory"); }, S.transfer.badAgent(1)],
  ["bad tool", (file) => Object.assign(file.agents[0].agent.tools, { custom: [{}] }), S.transfer.badAgent(1)],
  ["paths", (file) => { file.agents[0].contextFiles = ["relative.md"]; }, S.transfer.badPaths(1)],
  ["duplicate paths", (file) => { file.agents[0].contextFiles = ["/same", "/same"]; }, S.transfer.badPaths(1)],
  ["schedule list", (file) => Object.assign(file.agents[0], { schedules: null }), S.transfer.badSchedules(1)],
  ["schedule", (file) => { file.agents[0].schedules[0].name = ""; }, S.transfer.badSchedule(1, 1)],
  ["trigger", (file) => { file.agents[0].schedules[0].trigger = { kind: "cron", expression: "not cron" }; }, S.transfer.badSchedule(1, 1)],
  ["output", (file) => { file.agents[0].schedules[0].output = { file: "../escape" }; }, S.transfer.badSchedule(1, 1)],
  ["output shape", (file) => Object.assign(file.agents[0].schedules[0], { output: "bad" }), S.transfer.badSchedule(1, 1)],
  ["dangling ref", (file) => { file.workflows[0].steps[0].agentId = "a99"; }, S.transfer.danglingRef(1)],
  ["duplicate ref", (file) => { file.agents[1].ref = "a1"; }, S.transfer.badRef(2)],
  ["invalid ref", (file) => { file.agents[0].ref = "../path"; }, S.transfer.badRef(1)],
  ["workflow", (file) => { file.workflows[0].steps = []; }, S.transfer.badWorkflow(1)],
];
it.each(invalid)("reports a readable %s error", (_name, mutate, error) => {
  const { file } = transferFile(); mutate(file);
  const result = parseImport(JSON.stringify(file), "/fake-app-data");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.errors).toContain(error);
});

it.each(["{", "not JSON", ""])("rejects invalid JSON: %j", (text) => {
  expect(parseImport(text, "/fake-app-data")).toEqual({ ok: false, errors: [S.transfer.invalidJson] });
});
it("enforces the UTF-8 byte limit including multi-byte characters", () => {
  expect(parseImport("é".repeat(MAX_TRANSFER_BYTES / 2 + 1), "/fake-app-data")).toEqual({ ok: false, errors: [S.transfer.tooLarge] });
  const valid = JSON.stringify(transferFile().file);
  expect(parseImport(valid + " ".repeat(MAX_TRANSFER_BYTES - Buffer.byteLength(valid)), "/fake-app-data").ok).toBe(true);
  expect(parseImport(valid + " ".repeat(MAX_TRANSFER_BYTES - Buffer.byteLength(valid) + 1), "/fake-app-data")).toEqual({ ok: false, errors: [S.transfer.tooLarge] });
});
it("ignores unknown fields at every supported level while keeping validators strict", () => {
  const { file } = transferFile();
  const expected = structuredClone(file);
  for (const value of [file, file.agents[0], file.agents[0].agent, file.agents[0].agent.identity, file.agents[0].agent.tools,
    file.agents[0].agent.memory.categories, file.agents[0].schedules[0], file.agents[0].schedules[0].trigger, file.workflows[0], file.workflows[0].steps[0]]) {
    Object.assign(value, { future: "ignored" });
  }
  Object.assign(file.agents[0].agent, { apiKey: "ignored", hasApiKey: true, id: "ignored" });
  Object.assign(file.agents[0].schedules[0], { projectId: "ignored", id: "ignored", agentId: "ignored" });
  Object.assign(file.workflows[0].steps[0], { projectId: "ignored" });
  expect(parseImport(JSON.stringify(file), "/fake-app-data")).toEqual({ ok: true, plan: expected });
});

it("ignores injected webhook credentials and nested tool/header extras on import", () => {
  const { file } = transferFile();
  file.agents[0].agent.tools.custom = [{ id: "http", name: "http", description: "Fixture HTTP tool", type: "http", url: "https://fixture.invalid",
    method: "GET", headers: [{ name: "X-Test", value: "saved header" }] }];
  const expected = structuredClone(file);
  Object.assign(file.agents[0].schedules[0], { output: { webhook: { url: "https://private.invalid", secret: "DO-NOT-IMPORT" } } });
  const tool = file.agents[0].agent.tools.custom[0];
  Object.assign(tool, { future: true });
  if (tool.type === "http") Object.assign(tool.headers[0], { future: true });
  expect(parseImport(JSON.stringify(file), "/fake-app-data")).toEqual({ ok: true, plan: expected });
});

it.each([String.raw`\\host\share\file.md`, "//host/share/file.md", "/fake-app-data/agents/ada/agent.json", "/fake-app-data", "/elsewhere/../fake-app-data/private"])("rejects unsafe pinned path %s without opening it", (path) => {
  const { file } = transferFile(); file.agents[0].contextFiles = [path];
  expect(parseImport(JSON.stringify(file), "/fake-app-data")).toEqual({ ok: false, errors: [S.transfer.unsafePaths(1)] });
});

it("accepts pinned paths beside the app data folder", () => {
  const { file } = transferFile(); file.agents[0].contextFiles = ["/fake-app-data-other/context.md"];
  expect(parseImport(JSON.stringify(file), "/fake-app-data").ok).toBe(true);
});

it("accepts 100 agents and refuses 101", () => {
  const { file } = transferFile();
  file.agents = Array.from({ length: 100 }, (_, index) => ({ ...file.agents[0], ref: `a${index + 1}` }));
  expect(parseImport(JSON.stringify(file), "/fake-app-data").ok).toBe(true);
  file.agents.push({ ...file.agents[0], ref: "a101" });
  expect(parseImport(JSON.stringify(file), "/fake-app-data")).toEqual({ ok: false, errors: [S.transfer.tooManyAgents] });
});

it("accepts 50 schedules per agent and refuses 51", () => {
  const { file } = transferFile();
  file.agents[0].schedules = Array.from({ length: 50 }, () => file.agents[0].schedules[0]);
  expect(parseImport(JSON.stringify(file), "/fake-app-data").ok).toBe(true);
  file.agents[0].schedules.push(file.agents[0].schedules[0]);
  expect(parseImport(JSON.stringify(file), "/fake-app-data")).toEqual({ ok: false, errors: [S.transfer.tooManySchedules(1)] });
});
