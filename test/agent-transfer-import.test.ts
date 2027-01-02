import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { importAgents, previewImport } from "../src/agent-transfer-import.js";
import { MAX_TRANSFER_NAME } from "../src/agents/transfer-types.js";
import { SessionFileStore } from "../src/session-files.js";
import { S } from "../src/strings.js";
import { agentInput, draft } from "./agent-fixtures.js";
import { scheduleInput } from "./schedule-fixtures.js";
import { workflowCondition, workflowInput, workflowStep } from "./workflow-fixtures.js";
import { transferFile, transferStores } from "./agent-transfer-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-transfer-import-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it("imports agents first, disables schedules, remaps workflows and retains paths without reading them", async () => {
  const f = await transferStores(root);
  const { file } = transferFile();
  file.agents[0].contextFiles = [join(root, "..", "missing-context.md")];
  file.agents[0].schedules[0].output = { file: "reports/result.md", notify: true };
  const save = vi.spyOn(f.agents, "save");
  const schedule = vi.spyOn(f.schedules, "importDisabled");
  const workflow = vi.spyOn(f.workflows, "create");
  const result = await importAgents(JSON.stringify(file), {}, f);
  expect(result).toEqual({
    agents: 2,
    schedules: 1,
    workflows: 2,
    savedAgentNames: ["Ada", "Grace"],
    skippedAgents: 0,
    skippedWorkflows: [],
    errors: [],
  });
  const agents = await f.agents.list();
  expect(agents.map((agent) => [agent.id, agent.imported])).toEqual([
    ["ada", true],
    ["grace", true],
  ]);
  expect(agents[0].contextFiles).toEqual(file.agents[0].contextFiles);
  expect(await f.schedules.list()).toMatchObject([
    { agentId: "ada", enabled: false, output: { notify: true } },
  ]);
  expect((await f.schedules.list())[0].output).not.toHaveProperty("file");
  expect(
    (await f.workflows.list())
      .find((item) => item.name === "Together")
      ?.steps.map((step) => step.agentId),
  ).toEqual(["ada", "grace"]);
  expect(Math.max(...save.mock.invocationCallOrder)).toBeLessThan(
    schedule.mock.invocationCallOrder[0],
  );
  expect(schedule.mock.invocationCallOrder[0]).toBeLessThan(workflow.mock.invocationCallOrder[0]);
  expect(f.keychain.get).not.toHaveBeenCalled();
  expect(f.keychain.set).not.toHaveBeenCalled();
});

it("previews case-insensitive conflicts without writing anything", async () => {
  const f = await transferStores(root);
  const saved = await f.agents.save(draft("ADA"));
  const save = vi.spyOn(f.agents, "save");
  const preview = await previewImport(JSON.stringify(transferFile().file), f.agents, root);
  expect(preview).toMatchObject({ ok: true, conflicts: { a1: saved.id } });
  expect(save).not.toHaveBeenCalled();
  expect(await f.schedules.list()).toEqual([]);
});

it("imports watch schedules disabled and keeps parallel steps and branch targets", async () => {
  const f = await transferStores(root);
  const { file } = transferFile();
  file.agents[0].schedules[0].trigger = {
    kind: "watch",
    folder: "/other-machine/inbox",
    pattern: "*.pdf",
  };
  file.workflows[0].steps = [
    workflowStep({ id: "s1", agentId: "a1" }),
    workflowStep({
      id: "s2",
      agentId: "a2",
      parallel: true,
      condition: workflowCondition({ onMatch: "s2", onNoMatch: "end" }),
    }),
    workflowStep({ id: "s3", agentId: "a1" }),
  ];
  const result = await importAgents(JSON.stringify(file), {}, f);
  expect(result).toMatchObject({ agents: 2, schedules: 1, workflows: 2, errors: [] });
  expect(await f.schedules.list()).toMatchObject([
    { enabled: false, trigger: file.agents[0].schedules[0].trigger },
  ]);
  const workflow = (await f.workflows.list()).find((item) => item.name === file.workflows[0].name)!;
  expect(workflow.steps).toEqual(
    file.workflows[0].steps.map((step) => ({
      ...step,
      agentId: step.agentId === "a1" ? "ada" : "grace",
    })),
  );
});

it.each(["//host/share/inbox", "app-data"])(
  "rejects the unsafe watch folder %s before saving any imports",
  async (path) => {
    const f = await transferStores(root);
    const { file } = transferFile();
    file.agents[0].schedules[0].trigger = {
      kind: "watch",
      folder: path === "app-data" ? join(root, "agents") : path,
    };
    const text = JSON.stringify(file);
    const save = vi.spyOn(f.agents, "save");
    expect(await previewImport(text, f.agents, root)).toMatchObject({
      ok: false,
      errors: [S.transfer.unsafePaths(1)],
    });
    expect(await importAgents(text, {}, f)).toMatchObject({
      agents: 0,
      schedules: 0,
      workflows: 0,
      errors: [S.transfer.unsafePaths(1)],
    });
    expect(save).not.toHaveBeenCalled();
    expect(await f.schedules.list()).toEqual([]);
  },
);

it("skips an agent, its schedules and workflows that need it, listing skipped workflow names", async () => {
  const f = await transferStores(root);
  await f.agents.save(draft("Grace"));
  const result = await importAgents(JSON.stringify(transferFile().file), { a2: "skip" }, f);
  expect(result).toEqual({
    agents: 1,
    schedules: 1,
    workflows: 1,
    savedAgentNames: ["Ada"],
    skippedAgents: 1,
    skippedWorkflows: ["Together"],
    errors: [],
  });
  expect((await f.agents.get("grace"))?.imported).toBeUndefined();
  expect((await f.workflows.list())[0].steps[0].agentId).toBe("ada");
});

it("defaults to Rename and selects the next free number after an existing (2)", async () => {
  const f = await transferStores(root);
  await f.agents.save(draft("aDA"));
  await f.agents.save(draft("Ada (2)"));
  const result = await importAgents(JSON.stringify(transferFile().file), {}, f);
  expect(result.errors).toEqual([]);
  const imported = (await f.agents.list()).find((agent) => agent.identity.name === "Ada (3)")!;
  expect(imported.imported).toBe(true);
  expect((await f.schedules.list())[0].agentId).toBe(imported.id);
  expect(
    (await f.workflows.list()).find((workflow) => workflow.name === "Together")?.steps[0].agentId,
  ).toBe(imported.id);
});

it("reserves names for conflicts within the same file and caps generated names", async () => {
  const f = await transferStores(root);
  const { file } = transferFile();
  const name = "A".repeat(MAX_TRANSFER_NAME);
  await f.agents.save(draft(name));
  file.agents.forEach((entry) => {
    entry.agent.identity.name = name;
  });
  expect((await previewImport(JSON.stringify(file), f.agents, root)).conflicts).toHaveProperty(
    "a2",
  );
  expect((await importAgents(JSON.stringify(file), {}, f)).errors).toEqual([]);
  const imported = (await f.agents.list()).filter((agent) => agent.imported);
  expect(imported.map((agent) => agent.identity.name)).toEqual([
    name.slice(0, 96) + " (2)",
    name.slice(0, 96) + " (3)",
  ]);
  expect(imported.every((agent) => agent.identity.name.length === MAX_TRANSFER_NAME)).toBe(true);
});

it("Replace keeps id, key, memory, sessions and existing schedules and workflows", async () => {
  const f = await transferStores(root);
  const old = await f.agents.save(draft("Ada"), "PRIVATE-KEY");
  await f.agents.saveMemory(old.id, "PRIVATE MEMORY FILE");
  await f.agents.updateContextFiles(old.id, async () => [join(root, "old-context")]);
  await f.schedules.create(scheduleInput());
  await f.workflows.create(workflowInput());
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const session = await sessions.create({
    agentId: old.id,
    agentName: "Ada",
    agentBackend: "claude",
    text: "Saved session",
  });
  const { file } = transferFile();
  file.agents[0].agent.identity.role = "Imported role";
  file.agents[0].agent.memory.seed = "Imported seed";
  file.agents[0].contextFiles = [join(root, "..", "new-context")];
  const result = await importAgents(JSON.stringify(file), { a1: "replace" }, f);
  expect(result.errors).toEqual([]);
  const saved = await f.agents.get(old.id);
  expect(saved).toMatchObject({
    id: old.id,
    createdAt: old.createdAt,
    hasApiKey: true,
    imported: true,
    identity: { role: "Imported role" },
    contextFiles: file.agents[0].contextFiles,
    memory: { seed: "Imported seed" },
  });
  expect(await f.keychain.get(old.id)).toBe("PRIVATE-KEY");
  expect(await f.agents.readMemory(old.id)).toEqual({
    text: "PRIVATE MEMORY FILE",
    overLimit: false,
  });
  expect(await sessions.get(session.id)).toEqual(session);
  expect((await f.schedules.list()).map((schedule) => [schedule.name, schedule.enabled])).toEqual([
    ["Daily review", true],
    ["Daily review (imported)", false],
  ]);
  expect((await f.workflows.list()).map((workflow) => workflow.name)).toContain(
    "Review workflow (imported)",
  );
  expect(
    (await f.workflows.list()).find((workflow) => workflow.name === "Review workflow (imported)")
      ?.steps[0].agentId,
  ).toBe(old.id);
});

it("makes repeated imported schedule and workflow names unique within their limits", async () => {
  const f = await transferStores(root);
  const { file } = transferFile();
  file.agents[0].schedules[0].name = "S".repeat(100);
  file.workflows[0].name = "W".repeat(100);
  for (let i = 0; i < 3; i++)
    expect((await importAgents(JSON.stringify(file), {}, f)).errors).toEqual([]);
  for (const list of [await f.schedules.list(), await f.workflows.list()]) {
    expect(new Set(list.map((item) => item.name)).size).toBe(list.length);
    expect(list.every((item) => item.name.length <= 100)).toBe(true);
    expect(list.some((item) => item.name.endsWith(" (imported)"))).toBe(true);
    expect(list.some((item) => item.name.endsWith(" (imported 2)"))).toBe(true);
  }
});

it.each([null, [], { a1: "delete" }, { a99: "skip" }, { a1: "replace" }])(
  "rejects invalid or stale choices before saving: %j",
  async (choices) => {
    const f = await transferStores(root);
    const save = vi.spyOn(f.agents, "save");
    expect((await importAgents(JSON.stringify(transferFile().file), choices, f)).errors).toEqual([
      S.transfer.invalidChoices,
    ]);
    expect(save).not.toHaveBeenCalled();
  },
);

it("revalidates changed import text before any writes", async () => {
  const f = await transferStores(root);
  const { file } = transferFile();
  expect((await previewImport(JSON.stringify(file), f.agents, root)).ok).toBe(true);
  file.agents[0].agent.identity.name = "";
  expect((await importAgents(JSON.stringify(file), {}, f)).errors).toContain(
    S.transfer.badAgent(1),
  );
  expect(await f.agents.list()).toEqual([]);
});

it.each(["agent", "schedule", "workflow"])(
  "stops at a failing %s write and reports only completed imports",
  async (stage) => {
    const f = await transferStores(root);
    const { file } = transferFile();
    if (stage === "agent") {
      const rename = fs.rename;
      vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
        if (String(target) === join(root, "agents", "grace"))
          throw new Error("Private path and secret");
        return rename(source, target);
      });
    } else if (stage === "schedule")
      vi.spyOn(f.schedules, "importDisabled").mockRejectedValueOnce(
        new Error("Private path and secret"),
      );
    else
      vi.spyOn(f.workflows, "create").mockRejectedValueOnce(new Error("Private path and secret"));
    const result = await importAgents(JSON.stringify(file), {}, f);
    expect(result).toMatchObject({
      agents: stage === "agent" ? 1 : 2,
      schedules: stage === "workflow" ? 1 : 0,
      workflows: 0,
      errors: [S.transfer.importError],
    });
    expect(result.savedAgentNames).toEqual(stage === "agent" ? ["Ada"] : ["Ada", "Grace"]);
    expect((await fs.readdir(join(root, "agents"))).some((name) => name.startsWith(".tmp-"))).toBe(
      false,
    );
    expect(await f.workflows.list()).toEqual([]);
    expect((await f.agents.list()).every((agent) => agent.imported)).toBe(true);
  },
);

it("retains the review gate through import saves and context changes, then clears it on editor save", async () => {
  const f = await transferStores(root);
  const file = JSON.stringify(transferFile().file);
  await importAgents(file, {}, f);
  await importAgents(file, { a1: "replace", a2: "skip" }, f);
  let agent = (await f.agents.get("ada"))!;
  expect(agent.imported).toBe(true);
  agent = await f.agents.updateContextFiles(agent.id, async () => [join(root, "path-only")]);
  expect(agent.imported).toBe(true);
  await f.agents.saveMemory(agent.id, "Reviewed memory alone");
  expect((await f.agents.get(agent.id))?.imported).toBe(true);
  const saved = await f.agents.save(agentInput(agent));
  expect(saved.imported).toBeUndefined();
  const metadata = JSON.parse(
    await fs.readFile(join(root, "agents", agent.id, "agent.json"), "utf8"),
  );
  expect(metadata).toEqual({ contextFiles: [join(root, "path-only")] });
});

it("a failed editor save leaves the review gate set", async () => {
  const f = await transferStores(root);
  await importAgents(JSON.stringify(transferFile().file), {}, f);
  const agent = (await f.agents.get("ada"))!;
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
    if (String(target).endsWith("identity.json")) throw new Error("Write failed");
    return rename(source, target);
  });
  await expect(
    f.agents.save({ ...agentInput(agent), identity: { ...agent.identity, role: "New role" } }),
  ).rejects.toThrow();
  expect((await f.agents.get(agent.id))?.imported).toBe(true);
});

it("a failed final review-marker write keeps committed settings and key consistent and gated", async () => {
  const f = await transferStores(root);
  await importAgents(JSON.stringify(transferFile().file), {}, f);
  const agent = (await f.agents.get("ada"))!;
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
    if (String(target).endsWith("agent.json")) throw new Error("Write failed");
    return rename(source, target);
  });
  await expect(
    f.agents.save(
      { ...agentInput(agent), identity: { ...agent.identity, role: "Reviewed role" } },
      "new-fixture-key",
    ),
  ).rejects.toThrow();
  expect(await f.agents.get(agent.id)).toMatchObject({
    imported: true,
    hasApiKey: true,
    identity: { role: "Reviewed role" },
  });
  expect(await f.keychain.get(agent.id)).toBe("new-fixture-key");
});

it("a replacement that fails during file publication gates any partially updated settings", async () => {
  const f = await transferStores(root);
  await f.agents.save(draft());
  const { file } = transferFile();
  file.agents[0].agent.identity.role = "Imported role";
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
    if (String(target).endsWith("identity.json")) throw new Error("Write failed");
    return rename(source, target);
  });
  const result = await importAgents(JSON.stringify(file), { a1: "replace" }, f);
  expect(result).toMatchObject({
    agents: 0,
    schedules: 0,
    workflows: 0,
    errors: [S.transfer.importError],
  });
  expect((await f.agents.get("ada"))?.imported).toBe(true);
  expect(await fs.readdir(join(root, "agents"))).toEqual(["ada"]);
});

it("limits the project-free schedule save path to disabled schedules without webhooks", async () => {
  const f = await transferStores(root);
  for (const changes of [
    { enabled: true },
    { projectId: "project" },
    { output: { webhook: { url: "https://fixture.invalid" } } },
  ]) {
    await expect(
      f.schedules.importDisabled({ ...scheduleInput({ enabled: false }), ...changes }),
    ).rejects.toMatchObject({ code: "invalid" });
  }
  await expect(
    f.schedules.create(scheduleInput({ enabled: false, output: { file: "output.md" } })),
  ).rejects.toMatchObject({ code: "invalid", field: "output.file" });
  expect(await f.schedules.list()).toEqual([]);
});

it("offers only the first Bob Replace and rejects two direct replacements before any writes", async () => {
  const f = await transferStores(root);
  const bob = await f.agents.save(draft("Bob"));
  const { file } = transferFile();
  file.agents.forEach((entry) => {
    entry.agent.identity.name = "Bob";
  });
  const source = JSON.stringify(file);
  expect((await previewImport(source, f.agents, root)).conflicts).toEqual({ a1: bob.id, a2: "" });
  const save = vi.spyOn(f.agents, "save");
  expect(await importAgents(source, { a1: "replace", a2: "replace" }, f)).toMatchObject({
    agents: 0,
    savedAgentNames: [],
    errors: [S.transfer.duplicateReplace],
  });
  expect(save).not.toHaveBeenCalled();
  expect((await importAgents(source, { a1: "skip", a2: "replace" }, f)).errors).toEqual([
    S.transfer.invalidChoices,
  ]);
  expect(save).not.toHaveBeenCalled();
  expect((await importAgents(source, { a1: "replace" }, f)).savedAgentNames).toEqual([
    "Bob",
    "Bob (2)",
  ]);
});

it("uses the shared preview allocation for names colliding with existing and imported names", async () => {
  const { importNames } = await import("../src/agents/transfer-names.js");
  const f = await transferStores(root);
  await f.agents.save(draft("Bob"));
  await f.agents.save(draft("Bob (2)"));
  const { file } = transferFile();
  file.agents[0].agent.identity.name = "Bob";
  file.agents[1].agent.identity.name = "Bob (3)";
  const source = JSON.stringify(file);
  const preview = await previewImport(source, f.agents, root);
  expect(preview.ok).toBe(true);
  if (!preview.ok) return;
  const names = importNames(preview.plan, preview.existingNames, {});
  expect(names).toEqual({ a1: "Bob (3)", a2: "Bob (3) (2)" });
  expect((await importAgents(source, {}, f)).savedAgentNames).toEqual(Object.values(names));
  expect(new Set((await f.agents.list()).map((agent) => agent.identity.name)).size).toBe(4);
});

it.each(["agent", "schedule", "workflow"])(
  "reports saved names and only processed workflow skips after a %s failure",
  async (stage) => {
    const f = await transferStores(root);
    const { file } = transferFile();
    file.workflows.push({ ...file.workflows[0], name: "After failure" });
    if (stage === "agent") vi.spyOn(f.agents, "save").mockRejectedValueOnce(new Error("Failed"));
    else if (stage === "schedule")
      vi.spyOn(f.schedules, "importDisabled").mockRejectedValueOnce(new Error("Failed"));
    else vi.spyOn(f.workflows, "create").mockRejectedValueOnce(new Error("Failed"));
    const result = await importAgents(JSON.stringify(file), { a2: "skip" }, f);
    expect(result.savedAgentNames).toEqual(stage === "agent" ? [] : ["Ada"]);
    expect(result.skippedWorkflows).toEqual([]);
    expect(result.errors).toEqual([S.transfer.importError]);
  },
);

it("retains completed workflow skips when a later workflow fails", async () => {
  const f = await transferStores(root);
  const { file } = transferFile();
  file.workflows.reverse();
  vi.spyOn(f.workflows, "create").mockRejectedValueOnce(new Error("Failed"));
  const result = await importAgents(JSON.stringify(file), { a2: "skip" }, f);
  expect(result.skippedWorkflows).toEqual(["Together"]);
  expect(result.savedAgentNames).toEqual(["Ada"]);
  expect(result.errors).toEqual([S.transfer.importError]);
});

it.each([false, true, undefined])(
  "drops imported schedule file output while retaining notify %s",
  async (notify) => {
    const f = await transferStores(root);
    const saved = await f.schedules.importDisabled(
      scheduleInput({ enabled: false, output: { file: "result.md", notify } }),
    );
    expect(saved.output?.file).toBeUndefined();
    expect(!!saved.output?.notify).toBe(!!notify);
    expect((await f.schedules.list())[0].output?.file).toBeUndefined();
  },
);

it("remaps imported helper references and drops missing references", async () => {
  const f = await transferStores(root);
  const { file } = transferFile();
  file.agents[0].agent.helpers = { agentIds: ["a2", "a999"], maxCalls: 8 };
  expect((await importAgents(JSON.stringify(file), {}, f)).errors).toEqual([]);
  expect((await f.agents.get("ada"))?.helpers).toEqual({ agentIds: ["grace"], maxCalls: 8 });
});
