import { expect, it, vi } from "vitest";
import { StorageError } from "../src/storage-result.js";
import { ipcFixture, savedAgent } from "./agent-fixtures.js";

const input = { type: "code", name: "App" } as const;
function fixture() {
  const project = {
    ...input,
    id: "app",
    createdAt: "2026-01-01T00:00:00.000Z",
    additionalContext: "",
    agents: [],
    contextFiles: [],
  };
  const store = {
    list: vi.fn(async () => [project]),
    create: vi.fn(async () => project),
    update: vi.fn(async () => project),
    setAgents: vi.fn(async () => project),
    delete: vi.fn(async () => {}),
    updateContextFiles: vi.fn(async () => project),
  };
  const agents = {
    versions: vi.fn(),
    version: vi.fn(),
    restore: vi.fn(),
    list: vi.fn(async () => []),
    save: vi.fn(async () => savedAgent()),
    delete: vi.fn(async () => {}),
    updateContextFiles: vi.fn(async () => savedAgent()),
    get: vi.fn(async () => savedAgent()),
    readKnowledgeIndex: vi.fn(async () => undefined),
    setKnowledgeBase: vi.fn(async () => savedAgent()),
    readMemory: vi.fn(async () => ({ text: "", overLimit: false })),
    saveMemory: vi.fn(async () => {}),
  };
  return { ...ipcFixture({ store: agents, projects: store }), project, store };
}

it("passes all project calls from the trusted main frame", async () => {
  const f = fixture();
  expect(await f.invoke("projects:list")).toEqual({ ok: true, value: [f.project] });
  expect(await f.invoke("projects:create", input)).toEqual({ ok: true, value: f.project });
  expect(f.store.create).toHaveBeenCalledExactlyOnceWith(input);
  expect(await f.invoke("projects:update", "app", input)).toEqual({ ok: true, value: f.project });
  expect(f.store.update).toHaveBeenCalledExactlyOnceWith("app", input);
  expect(await f.invoke("projects:setAgents", "app", ["ada"])).toEqual({
    ok: true,
    value: f.project,
  });
  expect(f.store.setAgents).toHaveBeenCalledExactlyOnceWith("app", ["ada"]);
  expect(await f.invoke("projects:delete", "app")).toEqual({ ok: true, value: undefined });
  expect(f.store.delete).toHaveBeenCalledExactlyOnceWith("app");
});

it.each(["unknown", "subframe", "missing", "destroyed"])(
  "rejects a project call from a %s sender",
  async (kind) => {
    const f = fixture();
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    expect(await f.invoke("projects:list")).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("projects:create", input)).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("projects:update", "app", input)).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("projects:delete", "app")).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("projects:setAgents", "app", ["ada"])).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(f.store.list).not.toHaveBeenCalled();
    expect(f.store.create).not.toHaveBeenCalled();
    expect(f.store.update).not.toHaveBeenCalled();
    expect(f.store.setAgents).not.toHaveBeenCalled();
    expect(f.store.delete).not.toHaveBeenCalled();
  },
);

it("rejects wrong argument counts before calling the project store", async () => {
  const f = fixture();
  for (const [channel, args] of [
    ["list", ["extra"]],
    ["create", []],
    ["create", [input, "extra"]],
    ["setAgents", []],
    ["setAgents", ["app"]],
    ["setAgents", ["app", [], "extra"]],
    ["update", []],
    ["update", ["app"]],
    ["update", ["app", input, "extra"]],
    ["delete", []],
    ["delete", ["app", "extra"]],
  ] as const) {
    expect(await f.invoke(`projects:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
  }
  expect(f.store.list).not.toHaveBeenCalled();
  expect(f.store.create).not.toHaveBeenCalled();
  expect(f.store.update).not.toHaveBeenCalled();
  expect(f.store.setAgents).not.toHaveBeenCalled();
  expect(f.store.delete).not.toHaveBeenCalled();
});

it.each(["storage", "invalid", "unexpected"])(
  "returns safe project errors for %s failures",
  async (code) => {
    const f = fixture();
    const error =
      code === "unexpected"
        ? new Error("Private file path")
        : new StorageError(code as "storage" | "invalid");
    f.store.create.mockRejectedValue(error);
    f.store.list.mockRejectedValue(error);
    f.store.update.mockRejectedValue(error);
    f.store.setAgents.mockRejectedValue(error);
    f.store.delete.mockRejectedValue(error);
    const expected = { ok: false, code: code === "unexpected" ? "storage" : code };
    expect(await f.invoke("projects:create", input)).toEqual(expected);
    expect(await f.invoke("projects:list")).toEqual(expected);
    expect(await f.invoke("projects:update", "app", input)).toEqual(expected);
    expect(await f.invoke("projects:setAgents", "app", [])).toEqual(expected);
    expect(await f.invoke("projects:delete", "app")).toEqual(expected);
  },
);
