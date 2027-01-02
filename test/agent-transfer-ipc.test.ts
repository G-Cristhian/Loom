import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseImport } from "../src/agents/agent-transfer.js";
import {
  MAX_TRANSFER_BYTES,
  type AgentExportResult,
  type AgentImportResult,
  type ImportPreview,
  type PickImportResult,
} from "../src/agents/transfer-types.js";
import { agentExportFilename } from "../src/agent-transfer-files.js";
import { importAgents } from "../src/agent-transfer-import.js";
import { S } from "../src/strings.js";
import { ipcFixture } from "./agent-fixtures.js";
import { transferFile, transferStores } from "./agent-transfer-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-transfer-ipc-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const data = join(root, "data");
  const stores = await transferStores(data);
  return { ...stores, data, ...ipcFixture({ transfer: { ...stores, root: data } }) };
}
const calls: [string, unknown[]][] = [
  ["agents:export", [null]],
  ["agents:pickImport", []],
  ["agents:previewImport", ["{}"]],
  ["agents:import", ["{}", {}]],
];

it.each(calls)(
  "checks sender, main frame and arity before %s touches a store or dialog",
  async (channel, args) => {
    const f = await fixture();
    const read = vi.spyOn(f.agents, "list");
    expect(await f.invoke(channel, ...args, "extra")).toEqual({ ok: false, code: "invalid" });
    if (args.length) expect(await f.invoke(channel)).toEqual({ ok: false, code: "invalid" });
    for (const event of [
      { ...f.event, sender: {} },
      { ...f.event, senderFrame: {} },
    ]) {
      expect(await f.handlers.get(channel)!(event as typeof f.event, ...args)).toEqual({
        ok: false,
        code: "invalid",
      });
    }
    f.contents.isDestroyed.mockReturnValue(true);
    expect(await f.invoke(channel, ...args)).toEqual({ ok: false, code: "invalid" });
    expect(read).not.toHaveBeenCalled();
    expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
    expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
  },
);

it.each([null, "ada"])(
  "exports %j from stores using local refs, counts and a restrictive temporary file",
  async (id) => {
    const f = await fixture();
    await importAgents(JSON.stringify(transferFile().file), {}, f);
    const target = join(root, "export.loom-agents.json");
    f.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
    const rename = vi.spyOn(fs, "rename");
    const result = await f.invoke<AgentExportResult>("agents:export", id);
    expect(result).toEqual({
      ok: true,
      value: {
        canceled: false,
        agents: id ? 1 : 2,
        schedules: 1,
        workflows: id ? 1 : 2,
        skippedWorkflows: id ? 1 : 0,
      },
    });
    expect(f.dialog.showSaveDialog).toHaveBeenCalledWith(
      f.window,
      expect.objectContaining({
        defaultPath: id
          ? "Ada.loom-agents.json"
          : expect.stringMatching(/^loom-agents-\d{4}-\d{2}-\d{2}\.loom-agents\.json$/),
        filters: [{ name: S.transfer.fileType, extensions: ["json"] }],
      }),
    );
    const text = await fs.readFile(target, "utf8");
    expect(parseImport(text, f.data).ok).toBe(true);
    expect(text).not.toContain('"agentId": "ada"');
    expect(text).not.toContain('"imported"');
    expect(rename).toHaveBeenCalledWith(expect.stringContaining(".tmp-loom-agents-"), target);
    if (process.platform !== "win32") expect((await fs.stat(target)).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(root)).toEqual(["data", "export.loom-agents.json"]);
  },
);

it("cancels export and picker without creating files", async () => {
  const f = await fixture();
  expect(await f.invoke("agents:export", null)).toEqual({
    ok: true,
    value: { canceled: true, agents: 0, schedules: 0, workflows: 0, skippedWorkflows: 0 },
  });
  expect(await f.invoke("agents:pickImport")).toEqual({ ok: true, value: { canceled: true } });
  expect(await fs.readdir(root)).toEqual(["data"]);
});

it.each(["dialog", "missing-path", "rename"])(
  "leaves an existing export intact after a %s failure",
  async (kind) => {
    const f = await fixture();
    const target = join(root, "export.json");
    await fs.writeFile(target, "previous");
    f.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
    if (kind === "dialog")
      f.dialog.showSaveDialog.mockRejectedValueOnce(new Error("Private details"));
    else if (kind === "missing-path")
      f.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: "" });
    else vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("Private details"));
    expect(await f.invoke("agents:export", null)).toEqual({ ok: false, code: "storage" });
    expect(await fs.readFile(target, "utf8")).toBe("previous");
    expect(await fs.readdir(root)).toEqual(["data", "export.json"]);
  },
);

it("rejects paths as agent ids and prevents exports from overwriting app storage", async () => {
  const f = await fixture();
  for (const id of ["../path", "missing", {}, undefined])
    expect(await f.invoke("agents:export", id)).toEqual({ ok: false, code: "invalid" });
  expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
  f.dialog.showSaveDialog.mockResolvedValue({
    canceled: false,
    filePath: join(f.data, "agent.json"),
  });
  expect(await f.invoke("agents:export", null)).toEqual({ ok: false, code: "invalid" });
  expect(await fs.readdir(f.data)).toEqual(["agents", "schedules", "workflows"]);
});

it("sanitizes the default filename without using a name as a directory", () => {
  expect(agentExportFilename("../Ada\\other", new Date("2026-12-21"))).toBe(
    ".._Ada_other.loom-agents.json",
  );
  expect(agentExportFilename(null, new Date("2026-12-21"))).toBe(
    "loom-agents-2026-12-21.loom-agents.json",
  );
});

it("picks UTF-8 JSON, returns a read-only preview and re-parses the text for import", async () => {
  const f = await fixture();
  const path = join(root, "input.loom-agents.json");
  const text = JSON.stringify(transferFile().file);
  await fs.writeFile(path, text);
  f.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path] });
  const picked = await f.invoke<PickImportResult>("agents:pickImport");
  expect(picked).toMatchObject({
    ok: true,
    value: { canceled: false, text, preview: { ok: true, conflicts: {} } },
  });
  expect(f.dialog.showOpenDialog).toHaveBeenCalledWith(f.window, {
    filters: [{ name: S.transfer.fileType, extensions: ["loom-agents.json", "json"] }],
    properties: ["openFile"],
  });
  expect(await f.agents.list()).toEqual([]);
  const preview = await f.invoke<ImportPreview>("agents:previewImport", text);
  expect(preview).toMatchObject({ ok: true, value: { ok: true } });
  expect(await f.invoke("agents:import", "{}", {})).toMatchObject({
    ok: true,
    value: { agents: 0, errors: expect.arrayContaining([S.transfer.badFormat]) },
  });
  expect(await f.agents.list()).toEqual([]);
  expect(await f.invoke<AgentImportResult>("agents:import", text, {})).toMatchObject({
    ok: true,
    value: { agents: 2, schedules: 1, workflows: 2, errors: [] },
  });
});

it("returns readable parse and size errors for picker and dropped text", async () => {
  const f = await fixture();
  const path = join(root, "input.json");
  f.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path] });
  await fs.writeFile(path, "{");
  expect(await f.invoke("agents:pickImport")).toMatchObject({
    ok: true,
    value: { preview: { ok: false, errors: [S.transfer.invalidJson] } },
  });
  await fs.writeFile(path, "x".repeat(MAX_TRANSFER_BYTES + 1));
  expect(await f.invoke("agents:pickImport")).toMatchObject({
    ok: true,
    value: { text: "", preview: { ok: false, errors: [S.transfer.tooLarge] } },
  });
  expect(await f.invoke("agents:previewImport", "x".repeat(MAX_TRANSFER_BYTES + 1))).toMatchObject({
    ok: true,
    value: { ok: false, errors: [S.transfer.tooLarge] },
  });
  expect(await f.invoke("agents:previewImport", {})).toEqual({ ok: false, code: "invalid" });
  expect(await f.invoke("agents:import", {}, {})).toEqual({ ok: false, code: "invalid" });
});

it.each(["directory", "symlink", "invalid-utf8", "multiple", "missing"])(
  "refuses a %s picker result",
  async (kind) => {
    const f = await fixture();
    let path = join(root, "input.json");
    if (kind === "directory") path = f.data;
    else if (kind === "symlink") {
      const target = join(root, "original.json");
      await fs.writeFile(target, "{}");
      await fs.symlink(target, path);
    } else if (kind === "invalid-utf8") await fs.writeFile(path, Buffer.from([0xff]));
    f.dialog.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: kind === "multiple" ? [path, path] : [path],
    });
    expect((await f.invoke("agents:pickImport")).ok).toBe(false);
    expect(await f.agents.list()).toEqual([]);
  },
);

it("serializes concurrent import requests so default renames use current names", async () => {
  const f = await fixture();
  const text = JSON.stringify(transferFile().file);
  const results = await Promise.all([
    f.invoke("agents:import", text, {}),
    f.invoke("agents:import", text, {}),
  ]);
  expect(results).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ok: true,
        value: expect.objectContaining({ agents: 2, errors: [] }),
      }),
    ]),
  );
  expect((await f.agents.list()).map((agent) => agent.identity.name).sort()).toEqual([
    "Ada",
    "Ada (2)",
    "Grace",
    "Grace (2)",
  ]);
});

it("rejects oversized exports before opening the dialog or creating a file", async () => {
  const f = await fixture();
  const { agents } = transferFile();
  agents[0].harness.does = "x".repeat(MAX_TRANSFER_BYTES);
  vi.spyOn(f.agents, "list").mockResolvedValue(agents);
  expect(await f.invoke("agents:export", null)).toEqual({ ok: false, code: "invalid" });
  expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
  expect(await fs.readdir(root)).toEqual(["data"]);
});

it.each([String.raw`\\host\share\file.md`, "//host/share/file.md", "app-data"])(
  "rejects %s pinned paths in picker, dropped preview and direct main import",
  async (path) => {
    const f = await fixture();
    const { file } = transferFile();
    file.agents[0].contextFiles = [
      path === "app-data" ? join(f.data, "agents", "ada", "agent.json") : path,
    ];
    const text = JSON.stringify(file);
    const input = join(root, "input.json");
    await fs.writeFile(input, text);
    f.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [input] });
    const errors = [S.transfer.unsafePaths(1)];
    expect(await f.invoke("agents:pickImport")).toMatchObject({
      ok: true,
      value: { preview: { ok: false, errors } },
    });
    expect(await f.invoke("agents:previewImport", text)).toMatchObject({
      ok: true,
      value: { ok: false, errors },
    });
    expect(await f.invoke("agents:import", text, {})).toMatchObject({
      ok: true,
      value: { agents: 0, errors },
    });
    expect(await f.agents.list()).toEqual([]);
  },
);

it.each(["weird", null, 42, {}])(
  "imports an invalid knowledge setting %j as every",
  async (setting) => {
    const f = await fixture();
    const { file } = transferFile();
    (file.agents[0].agent as Record<string, unknown>).knowledgeSearch = setting;
    const result = await importAgents(JSON.stringify(file), {}, f);
    expect(result).toMatchObject({ agents: 2, errors: [] });
    expect(
      (await f.agents.list()).find((agent) => agent.identity.name === "Ada")?.knowledgeSearch,
    ).toBe("every");
  },
);
