// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installWebBridge } from "../ui/src/lib/web-bridge";
import { S } from "../src/strings.js";

class FakeEvents {
  static latest: FakeEvents;
  onerror: (() => void) | null = null;
  listeners = new Map<string, (event: MessageEvent) => void>();
  close = vi.fn();
  constructor(public url: string) { FakeEvents.latest = this; }
  addEventListener(channel: string, listener: (event: MessageEvent) => void) { this.listeners.set(channel, listener); }
}
beforeEach(() => { delete (window as unknown as { loom?: unknown }).loom; document.body.innerHTML = ""; history.replaceState(null, "", "/"); vi.stubGlobal("EventSource", FakeEvents); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });
const response = (status: number, data: unknown = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => data });
it("installs the invoke mapping and delivers SSE events", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response(200)).mockResolvedValueOnce(response(200, { ok: true, value: ["agent"] })); vi.stubGlobal("fetch", fetcher);
  await installWebBridge();
  expect(await window.loom.agents.list()).toEqual({ ok: true, value: ["agent"] });
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ channel: "agents:list", args: [], undefinedArgs: [] });
  expect(typeof window.loom.links.open).toBe("function"); expect(typeof window.loom.contextFiles.status).toBe("function");
  const listener = vi.fn(); const unsubscribe = window.loom.sessions.onEvent(listener);
  FakeEvents.latest.listeners.get("sessions:event")!({ data: '{"sessionId":"one","type":"started"}' } as MessageEvent);
  expect(listener).toHaveBeenCalledOnce(); unsubscribe();
  FakeEvents.latest.listeners.get("sessions:event")!({ data: '{}' } as MessageEvent); expect(listener).toHaveBeenCalledOnce();
});
it("removes the fragment before login, and shows the form on 401", async () => {
  history.replaceState(null, "", "/#k=secret");
  const fetcher = vi.fn(async (url: string, _options?: RequestInit) => { expect(location.hash).toBe(""); return url === "/api/login" ? response(200) : response(401); }); vi.stubGlobal("fetch", fetcher);
  await installWebBridge(); expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual({ passcode: "secret" });
  expect(await window.loom.settings.get()).toEqual({ ok: false, code: "storage" });
  expect(document.body.textContent).toContain(S.browserAccess.loginTitle);
});
it("shows the offline state and retries after a dropped stream and failed ping", async () => {
  vi.useFakeTimers(); const fetcher = vi.fn().mockResolvedValueOnce(response(200)).mockRejectedValue(new Error("offline")); vi.stubGlobal("fetch", fetcher);
  await installWebBridge(); FakeEvents.latest.onerror!(); await vi.waitFor(() => expect(document.body.textContent).toContain(S.browserAccess.notRunning));
  expect(document.body.textContent).toContain(S.browserAccess.openDesktop); expect(FakeEvents.latest.close).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000); expect(fetcher).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(2000); expect(fetcher).toHaveBeenCalledTimes(4);
});

it("encodes explicit undefined argument positions", async () => {
  const fetcher = vi.fn().mockResolvedValue(response(200, { ok: true })); vi.stubGlobal("fetch", fetcher);
  await installWebBridge();
  await window.loom.templates.save({ name: "test", text: "x" }, undefined);
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ channel: "templates:save", args: [expect.anything(), null], undefinedArgs: [1] });
});
