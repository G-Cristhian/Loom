// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installWebBridge } from "../ui/src/lib/web-bridge";
import { S } from "../src/strings.js";

beforeEach(() => {
  delete (window as unknown as { loom?: unknown }).loom;
  localStorage.clear();
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});
const response = (status: number, data: unknown = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => data,
});
function stream() {
  let emit!: (value: { value: Uint8Array; done: false }) => void;
  const read = () =>
    new Promise<{ value: Uint8Array; done: false }>((resolve) => {
      emit = resolve;
    });
  return {
    body: { getReader: () => ({ read }) },
    send: (text: string) => emit({ value: new TextEncoder().encode(text), done: false }),
  };
}
it("sends bearer tokens on calls and streams events", async () => {
  localStorage.setItem("loom.browserAccess.token", "session");
  const events = stream();
  const fetcher = vi.fn(async (url: string, _options?: RequestInit) =>
    url === "/api/events"
      ? { ...response(200), body: events.body }
      : url === "/api/ping"
        ? response(200)
        : response(200, { ok: true, value: ["agent"] }),
  );
  vi.stubGlobal("fetch", fetcher);
  await installWebBridge();
  expect(await window.loom.agents.list()).toEqual({ ok: true, value: ["agent"] });
  for (const call of fetcher.mock.calls)
    expect(call[1]!.headers).toMatchObject({ Authorization: "Bearer session" });
  const listener = vi.fn();
  const unsubscribe = window.loom.sessions.onEvent(listener);
  events.send('event: sessions:event\ndata: {"sessionId":"one"}\n\n');
  await vi.waitFor(() => expect(listener).toHaveBeenCalledWith({ sessionId: "one" }));
  unsubscribe();
});
it("strips the one-time code before exchanging it and saves the token", async () => {
  history.replaceState(null, "", "/#code=secret");
  const events = stream();
  const fetcher = vi.fn(async (url: string, _options?: RequestInit) => {
    expect(location.hash).toBe("");
    return url === "/api/login"
      ? response(200, { token: "new-token" })
      : url === "/api/events"
        ? { ...response(200), body: events.body }
        : response(401);
  });
  vi.stubGlobal("fetch", fetcher);
  await installWebBridge();
  expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual({ code: "secret" });
  expect(localStorage.getItem("loom.browserAccess.token")).toBe("new-token");
  expect(await window.loom.settings.get()).toEqual({ ok: false, code: "storage" });
  expect(document.body.textContent).toContain(S.browserAccess.loginTitle);
});
it("encodes explicit undefined argument positions", async () => {
  localStorage.setItem("loom.browserAccess.token", "session");
  const events = stream();
  const fetcher = vi.fn(async (url: string, _options?: RequestInit) =>
    url === "/api/events" ? { ...response(200), body: events.body } : response(200, { ok: true }),
  );
  vi.stubGlobal("fetch", fetcher);
  await installWebBridge();
  await window.loom.templates.save({ name: "test", text: "x" }, undefined);
  const call = fetcher.mock.calls.find(([url]) => url === "/api/invoke")!;
  expect(JSON.parse(call[1]!.body as string)).toMatchObject({
    channel: "templates:save",
    args: [expect.anything(), null],
    undefinedArgs: [1],
  });
});
