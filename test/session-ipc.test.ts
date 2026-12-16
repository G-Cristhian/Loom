import { expect, it, vi } from "vitest";
import { fakeSessionRunner, ipcFixture } from "./agent-fixtures.js";

const input = { agentId: "ada", text: "Hello" };
function fixture() {
  const sessions = { clear: vi.fn(async () => {}), list: vi.fn(async () => []), get: vi.fn(async () => { throw new Error("private path"); }) };
  const sessionRunner = fakeSessionRunner();
  return { ...ipcFixture({ sessions, sessionRunner }), sessions, sessionRunner };
}
it("registers session channels and sends events only to the registered window", async () => {
  const f = fixture();
  expect([...f.handlers.keys()]).toEqual(["sessions:clear", "sessions:list", "sessions:get", "sessions:send"]);
  expect(await f.invoke("sessions:list")).toEqual({ ok: true, value: [] });
  expect(await f.invoke("sessions:get", "session")).toEqual({ ok: false, code: "storage" });
  expect(await f.invoke("sessions:send", null, input)).toEqual({ ok: true, value: { sessionId: "session" } });
  expect(f.sessionRunner.send).toHaveBeenCalledExactlyOnceWith(null, input, expect.any(Function));
  expect(f.contents.send).toHaveBeenCalledExactlyOnceWith("sessions:event", { sessionId: "session", type: "started" });
  f.contents.isDestroyed.mockReturnValue(true);
  f.sessionRunner.send.mock.calls[0][2]({ sessionId: "session", type: "error", code: "failed" });
  expect(f.contents.send).toHaveBeenCalledTimes(1);
});
it.each(["unknown", "subframe", "missing", "destroyed"])("rejects session calls from a %s sender", async (kind) => {
  const f = fixture();
  if (kind === "unknown") Object.assign(f.event, { sender: {} });
  if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
  if (kind === "missing") Object.assign(f.event, { senderFrame: null });
  if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
  expect(await f.invoke("sessions:clear")).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.clear).not.toHaveBeenCalled();
  expect(await f.invoke("sessions:list")).toEqual({ ok: false, code: "invalid" });
  expect(await f.invoke("sessions:get", "session")).toEqual({ ok: false, code: "invalid" });
  expect(await f.invoke("sessions:send", null, input)).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.list).not.toHaveBeenCalled(); expect(f.sessions.get).not.toHaveBeenCalled(); expect(f.sessionRunner.send).not.toHaveBeenCalled();
});
it.each([
  ["clear", ["extra"]], ["list", ["extra"]], ["get", []], ["get", ["id", "extra"]],
  ["send", []], ["send", [null]], ["send", [null, input, "extra"]],
])("rejects the wrong argument count on %s", async (channel, args) => {
  const f = fixture(); expect(await f.invoke(`sessions:${channel}`, ...args as unknown[])).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.list).not.toHaveBeenCalled(); expect(f.sessions.get).not.toHaveBeenCalled(); expect(f.sessionRunner.send).not.toHaveBeenCalled();
});

it("refuses clearing while busy and reports removal failures", async () => {
  const f = fixture();
  f.sessionRunner.busy.mockReturnValue(true);
  expect(await f.invoke("sessions:clear")).toEqual({ ok: false, code: "busy" });
  expect(f.sessions.clear).not.toHaveBeenCalled();
  f.sessionRunner.busy.mockReturnValue(false);
  expect(await f.invoke("sessions:clear")).toEqual({ ok: true, value: undefined });
  expect(f.sessions.clear).toHaveBeenCalledOnce();
  f.sessions.clear.mockRejectedValueOnce(new Error("private failure"));
  expect(await f.invoke("sessions:clear")).toEqual({ ok: false, code: "storage" });
});
