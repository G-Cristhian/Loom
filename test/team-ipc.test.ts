import { expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { StorageError } from "../src/storage-result.js";
import { ipcFixture, savedAgent, unsupportedAgent } from "./agent-fixtures.js";

const input = {
  name: "Builders",
  type: "code",
  members: [{ agentSlug: "ada", roleLabel: "Lead Dev" }],
} as const;
function fixture() {
  const team = {
    ...input,
    members: [...input.members],
    description: "",
    id: "builders",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const store = {
    list: vi.fn(async () => [team]),
    create: vi.fn(async () => team),
    update: vi.fn(async () => team),
    delete: vi.fn(async () => {}),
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
  return { ...ipcFixture({ store: agents, teams: store }), team, store };
}

it("passes team list, create, update and delete calls from the trusted main frame", async () => {
  const f = fixture();
  expect(await f.invoke("teams:list")).toEqual({ ok: true, value: [f.team] });
  expect(await f.invoke("teams:create", input)).toEqual({ ok: true, value: f.team });
  expect(f.store.create).toHaveBeenCalledExactlyOnceWith(input);
  expect(await f.invoke("teams:update", "builders", input)).toEqual({ ok: true, value: f.team });
  expect(f.store.update).toHaveBeenCalledExactlyOnceWith("builders", input);
  expect(await f.invoke("teams:delete", "builders")).toEqual({ ok: true, value: undefined });
  expect(f.store.delete).toHaveBeenCalledExactlyOnceWith("builders");
});

it.each(["unknown", "subframe", "missing", "destroyed"])(
  "rejects team calls from a %s sender",
  async (kind) => {
    const f = fixture();
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    expect(await f.invoke("teams:list")).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("teams:create", input)).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("teams:update", "builders", input)).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(await f.invoke("teams:delete", "builders")).toEqual({ ok: false, code: "invalid" });
    expect(f.store.list).not.toHaveBeenCalled();
    expect(f.store.create).not.toHaveBeenCalled();
    expect(f.store.update).not.toHaveBeenCalled();
    expect(f.store.delete).not.toHaveBeenCalled();
  },
);

it("rejects wrong argument counts before calling the team store", async () => {
  const f = fixture();
  for (const [channel, args] of [
    ["list", ["extra"]],
    ["create", []],
    ["create", [input, "extra"]],
    ["update", []],
    ["update", ["builders"]],
    ["update", ["builders", input, "extra"]],
    ["delete", []],
    ["delete", ["builders", "extra"]],
  ] as const) {
    expect(await f.invoke(`teams:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
  }
  expect(f.store.list).not.toHaveBeenCalled();
  expect(f.store.create).not.toHaveBeenCalled();
  expect(f.store.update).not.toHaveBeenCalled();
  expect(f.store.delete).not.toHaveBeenCalled();
});

it.each(["storage", "invalid", "unexpected"])(
  "returns safe team errors for %s failures",
  async (code) => {
    const f = fixture();
    const error =
      code === "unexpected"
        ? new Error("Private file path")
        : new StorageError(code as "storage" | "invalid");
    f.store.create.mockRejectedValue(error);
    f.store.list.mockRejectedValue(error);
    f.store.update.mockRejectedValue(error);
    f.store.delete.mockRejectedValue(error);
    const expected = { ok: false, code: code === "unexpected" ? "storage" : code };
    expect(await f.invoke("teams:create", input)).toEqual(expected);
    expect(await f.invoke("teams:list")).toEqual(expected);
    expect(await f.invoke("teams:update", "builders", input)).toEqual(expected);
    expect(await f.invoke("teams:delete", "builders")).toEqual(expected);
  },
);

it("starts with the saved lead and available teammates, falling back when members are missing", async () => {
  const { registerTeamRunHandler } = await import("../src/team-ipc.js");
  const f = ipcFixture();
  const team = {
    id: "builders",
    name: "Builders",
    type: "code" as const,
    description: "",
    createdAt: new Date().toISOString(),
    leadAgentId: "grace",
    members: [
      { agentSlug: "ada", roleLabel: "Writer" },
      { agentSlug: "grace", roleLabel: "Lead" },
      { agentSlug: "missing", roleLabel: "Other" },
    ],
  };
  const teams = { list: vi.fn(async () => [team]) };
  const ada = savedAgent(),
    grace = savedAgent({ id: "grace" });
  const agents = { list: vi.fn(async () => [ada, grace]) };
  const send = vi.fn(async () => ({ sessionId: "session" }));
  registerTeamRunHandler(
    f.ipcMain,
    f.contents as unknown as import("electron").WebContents,
    teams,
    agents,
    { send: send as unknown as Parameters<typeof registerTeamRunHandler>[4]["send"] },
    vi.fn(),
  );
  expect(await f.invoke("teams:start", "builders", "Do it", "project")).toEqual({
    ok: true,
    value: { sessionId: "session" },
  });
  expect(send).toHaveBeenLastCalledWith(
    null,
    { agentId: "grace", text: "Do it", projectId: "project" },
    expect.any(Function),
    { tools: true, teamAgentIds: ["ada"], teamNotices: [S.teams.missing("missing")] },
  );
  agents.list.mockResolvedValue([ada]);
  expect(await f.invoke("teams:start", "builders", "Do it", undefined)).toEqual({
    ok: true,
    value: { sessionId: "session" },
  });
  expect(send).toHaveBeenLastCalledWith(
    null,
    { agentId: "ada", text: "Do it" },
    expect.any(Function),
    {
      tools: true,
      teamAgentIds: [],
      teamNotices: [S.teams.missing("grace"), S.teams.missing("missing"), S.teams.alone],
    },
  );
  agents.list.mockResolvedValue([ada, { ...unsupportedAgent(), id: "grace" }]);
  expect(await f.invoke("teams:start", "builders", "Do it", undefined)).toEqual({
    ok: true,
    value: { sessionId: "session" },
  });
  expect(send).toHaveBeenLastCalledWith(
    null,
    { agentId: "ada", text: "Do it" },
    expect.any(Function),
    {
      tools: true,
      teamAgentIds: [],
      teamNotices: [S.teams.missing("API"), S.teams.missing("missing"), S.teams.alone],
    },
  );
  team.members.splice(1);
  expect(await f.invoke("teams:start", "builders", "Solo", undefined)).toEqual({
    ok: true,
    value: { sessionId: "session" },
  });
  expect(send).toHaveBeenLastCalledWith(
    null,
    { agentId: "ada", text: "Solo" },
    expect.any(Function),
    { tools: true, teamAgentIds: [], teamNotices: [S.teams.alone] },
  );
  expect(await f.invoke("teams:start", "builders", "  ", undefined)).toEqual({
    ok: false,
    code: "invalid",
  });
  expect(send).toHaveBeenCalledTimes(4);
});
