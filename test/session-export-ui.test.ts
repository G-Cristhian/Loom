// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionChat } from "../ui/src/sessions/session-chat";
import type { SessionBridge } from "../src/sessions/bridge.js";
import { S } from "../src/strings.js";
import { deferred } from "./agent-fixtures.js";
import { exportSession } from "./session-export-fixtures.js";

const save = vi.fn<SessionBridge["export"]>();
beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, value: { canceled: false } });
  vi.stubGlobal("loom", { sessions: { export: save } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function chat(overrides: Partial<Parameters<typeof SessionChat>[0]> = {}) {
  const session = exportSession();
  // Keep the chat fixture small; exported Markdown is exercised without an eager HTML import.
  session.messages = [session.messages[0]];
  const props = { session, agentsReady: false, sending: false, error: false, onSend: vi.fn(async () => true), ...overrides };
  return { ...render(createElement(SessionChat, props)), props, user: userEvent.setup() };
}
const control = () => screen.getByRole("combobox", { name: S.sessions.export.label }) as HTMLSelectElement;

it("offers Export with all three formats in the session header", () => {
  chat();
  expect(control().closest("header")).toBeTruthy();
  expect(control().disabled).toBe(false);
  expect([...control().options].map((option) => option.text)).toEqual([S.sessions.export.label, ...Object.values(S.sessions.export.formats)]);
  expect(save).not.toHaveBeenCalled();
});
it.each(["streaming", "empty", "sending"])("disables Export while %s", (kind) => {
  const session = exportSession(); if (kind === "empty") session.messages = [];
  chat({ session, ...(kind === "streaming" ? { turn: { running: true, text: "In progress" } } : {}), sending: kind === "sending" });
  expect(control().disabled).toBe(true); expect(save).not.toHaveBeenCalled();
});
it("enables Export when streaming finishes", () => {
  const view = chat({ turn: { running: true, text: "Reply" } });
  expect(control().disabled).toBe(true);
  view.rerender(createElement(SessionChat, { ...view.props, turn: { running: false, text: "" } }));
  expect(control().disabled).toBe(false);
});
it.each(["md", "html", "pdf"] as const)("builds %s content, calls IPC, and announces success", async (format) => {
  const f = chat();
  await f.user.selectOptions(control(), format);
  expect(await screen.findByText(S.sessions.export.success)).toHaveProperty("textContent", "Exported.");
  expect(save).toHaveBeenCalledOnce();
  const input = save.mock.calls[0][0];
  expect(input).toMatchObject({ format, sessionId: f.props.session.id });
  expect(input.content.startsWith(format === "md" ? "# A conversation" : "<!doctype html>")).toBe(true);
  expect(input.content).toContain("keep this spacing");
  expect(screen.getByText(S.sessions.export.success).getAttribute("aria-live")).toBe("polite");
  expect(control().disabled).toBe(false); expect(control().value).toBe("");
});
it("shows nothing on cancellation and clears a previous success", async () => {
  const f = chat();
  await f.user.selectOptions(control(), "md"); await screen.findByText(S.sessions.export.success);
  save.mockResolvedValueOnce({ ok: true, value: { canceled: true } });
  await f.user.selectOptions(control(), "md");
  await waitFor(() => expect(control().disabled).toBe(false));
  expect(save).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(S.sessions.export.success)).toBeNull(); expect(screen.queryByText(S.sessions.export.error)).toBeNull();
});
it.each(["storage", "rejection"])("shows a short error on %s and allows retry", async (failure) => {
  const f = chat();
  if (failure === "storage") save.mockResolvedValueOnce({ ok: false, code: "storage" });
  else save.mockRejectedValueOnce(new Error("private file path"));
  await f.user.selectOptions(control(), "md");
  expect(await screen.findByText(S.sessions.export.error)).toBeTruthy();
  expect(screen.queryByText("private file path")).toBeNull(); expect(control().disabled).toBe(false);
  await f.user.selectOptions(control(), "md"); await screen.findByText(S.sessions.export.success);
  expect(screen.queryByText(S.sessions.export.error)).toBeNull();
});
it("disables duplicate exports while the save dialog is pending", async () => {
  const f = chat(); const result = deferred<Awaited<ReturnType<SessionBridge["export"]>>>();
  save.mockReturnValueOnce(result.promise);
  await f.user.selectOptions(control(), "md");
  expect(control().disabled).toBe(true); expect(control().getAttribute("aria-busy")).toBe("true");
  await f.user.selectOptions(control(), "pdf"); expect(save).toHaveBeenCalledOnce();
  await act(async () => { result.resolve({ ok: true, value: { canceled: false } }); });
  expect(control().disabled).toBe(false);
});
