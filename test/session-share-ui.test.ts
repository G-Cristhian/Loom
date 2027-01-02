// @vitest-environment jsdom
import { createElement, Fragment } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { SessionBridge, SessionShareBridge } from "../src/sessions/bridge.js";
import type { SessionShareStatus } from "../src/sessions/session-share.js";
import { MAX_EXPORT_BYTES } from "../src/sessions/session-export.js";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { SessionChat } from "../ui/src/sessions/session-chat";
import { SessionShareControl } from "../ui/src/sessions/session-share-control";
import { SessionShareBanner } from "../ui/src/sessions/session-share-banner";
import { sharedSessionHtml } from "../ui/src/sessions/session-export-html";
import { deferred } from "./agent-fixtures.js";
import { exportSession } from "./session-export-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";

const text = S.sessions.share;
const session = () => {
  const value = exportSession();
  value.messages = value.messages.slice(0, 2);
  return value;
};
const shareStatus = (id = "private-session-id"): SessionShareStatus => ({
  sessionId: id,
  title: "A conversation",
  port: 8765,
  url: `http://127.0.0.1:8765/s/${"a".repeat(43)}`,
});
let current: SessionShareStatus | null;
let listeners: Set<(status: SessionShareStatus | null) => void>;
const emit = (status: SessionShareStatus | null) => {
  current = status;
  listeners.forEach((listener) => listener(status));
};
const share = {
  start: vi.fn<SessionShareBridge["start"]>(),
  stop: vi.fn<SessionShareBridge["stop"]>(),
  status: vi.fn<SessionShareBridge["status"]>(),
  onChanged: vi.fn<SessionShareBridge["onChanged"]>(),
};
const save = vi.fn<SessionBridge["export"]>();
const openLink = vi.fn();
beforeAll(async () => {
  await import("../ui/src/sessions/markdown-reply");
});
beforeEach(() => {
  current = null;
  listeners = new Set();
  share.start.mockReset().mockImplementation(async () => {
    const status = shareStatus();
    emit(status);
    return { ok: true, value: status };
  });
  share.stop.mockReset().mockImplementation(async () => {
    emit(null);
    return { ok: true, value: undefined };
  });
  share.status.mockReset().mockImplementation(async () => ({ ok: true, value: current }));
  share.onChanged.mockReset().mockImplementation((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  });
  save.mockReset().mockResolvedValue({ ok: true, value: { canceled: false } });
  openLink.mockReset().mockResolvedValue({ ok: true, value: undefined });
  vi.stubGlobal("loom", { share, sessions: { export: save }, links: { open: openLink } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, "", "#/");
  localStorage.clear();
});
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const port = () => screen.getByRole("spinbutton", { name: text.port }) as HTMLInputElement;
function chat(overrides: Partial<Parameters<typeof SessionChat>[0]> = {}) {
  const props = {
    session: session(),
    agentsReady: false,
    sending: false,
    error: false,
    onSend: vi.fn(async () => true),
    ...overrides,
  };
  return { ...render(createElement(SessionChat, props)), props, user: userEvent.setup() };
}
async function dialog(banner = false) {
  const user = userEvent.setup();
  render(
    createElement(
      Fragment,
      null,
      createElement(SessionShareControl, { session: session(), disabled: false }),
      banner && createElement(SessionShareBanner),
    ),
  );
  await user.click(button(text.label));
  await screen.findByRole("dialog", { name: text.title });
  return user;
}

it("offers a separate Share button in the header", () => {
  chat();
  expect(button(text.label).closest("header")).toBeTruthy();
  expect(button(text.label).disabled).toBe(false);
});
it.each(["streaming", "sending", "empty", "only-user", "only-tool", "only-notice"])(
  "disables Share when %s",
  (kind) => {
    const value = session();
    if (kind === "empty") value.messages = [];
    if (kind === "only-user") value.messages = value.messages.slice(0, 1);
    if (kind === "only-tool") value.messages = [exportSession().messages[3]];
    if (kind === "only-notice") value.messages = [exportSession().messages[2]];
    chat({
      session: value,
      sending: kind === "sending",
      ...(kind === "streaming" ? { turn: { running: true, text: "Reply" } } : {}),
    });
    expect(button(text.label).disabled).toBe(true);
  },
);
it("enables sharing after streaming finishes, including failed replies", () => {
  const f = chat({ turn: { running: true, text: "Reply" } });
  const value = session();
  value.messages = [exportSession().messages[4]];
  f.rerender(
    createElement(SessionChat, { ...f.props, session: value, turn: { running: false, text: "" } }),
  );
  expect(button(text.label).disabled).toBe(false);
});
it.each(["Escape", "Cancel"])("closes with %s and returns focus to Share", async (kind) => {
  const user = await dialog();
  expect(screen.getByText(text.hint)).toBeTruthy();
  if (kind === "Escape") await user.keyboard("{Escape}");
  else await user.click(button(text.cancel));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(button(text.label));
  expect(listeners.size).toBe(0);
});
it("saves the shared HTML through export and announces Saved politely", async () => {
  const user = await dialog();
  await user.click(button(text.save));
  const saved = await screen.findByText(text.saved);
  expect(saved.getAttribute("aria-live")).toBe("polite");
  expect(save).toHaveBeenCalledExactlyOnceWith({
    sessionId: session().id,
    format: "html",
    content: sharedSessionHtml(session()),
  });
  expect(share.start).not.toHaveBeenCalled();
});
it.each(["cancel", "storage", "rejection"])(
  "handles HTML save %s without closing the dialog",
  async (kind) => {
    if (kind === "cancel") save.mockResolvedValueOnce({ ok: true, value: { canceled: true } });
    else if (kind === "storage") save.mockResolvedValueOnce({ ok: false, code: "storage" });
    else save.mockRejectedValueOnce(new Error("private details"));
    const user = await dialog();
    await user.click(button(text.save));
    await waitFor(() => expect(button(text.save).disabled).toBe(false));
    if (kind !== "cancel") expect(screen.getByText(S.sessions.export.error)).toBeTruthy();
    expect(screen.queryByText(text.saved)).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByText("private details")).toBeNull();
  },
);
it.each(["", "1023", "65536", "8765.5"])(
  "validates port %j only after a Start attempt and focuses it",
  async (value) => {
    const user = await dialog();
    expect(port().value).toBe("8765");
    expect(port().inputMode).toBe("numeric");
    fireEvent.change(port(), { target: { value } });
    expect(screen.queryByText(text.invalidPort)).toBeNull();
    await user.click(button(text.start));
    expect(screen.getByText(text.invalidPort)).toBeTruthy();
    expect(port().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(port());
    expect(share.start).not.toHaveBeenCalled();
  },
);
it("starts with the selected port and snapshot, closes the dialog and shows the banner", async () => {
  const user = await dialog(true);
  fireEvent.change(port(), { target: { value: "12345" } });
  await user.click(button(text.start));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(share.start).toHaveBeenCalledExactlyOnceWith({
    sessionId: session().id,
    port: 12345,
    content: sharedSessionHtml(session()),
  });
  expect(screen.getByRole("region", { name: S.share.region }).textContent).toContain(
    `Sharing "A conversation" at ${shareStatus().url}`,
  );
  expect(document.activeElement).toBe(button(text.label));
  expect(screen.getByRole("status").textContent).toBe(S.share.started);
});
it.each(["portInUse", "startFailed", "storage", "rejection"])(
  "shows %s under the port and focuses the field",
  async (kind) => {
    if (kind === "portInUse" || kind === "startFailed")
      share.start.mockResolvedValueOnce({ ok: true, value: { error: kind } });
    else if (kind === "storage") share.start.mockResolvedValueOnce({ ok: false, code: "storage" });
    else share.start.mockRejectedValueOnce(new Error("private error"));
    const user = await dialog();
    await user.click(button(text.start));
    const message = await screen.findByText(
      kind === "portInUse" ? text.portInUse(8765) : text.startFailed(8765),
    );
    expect(port().getAttribute("aria-describedby")).toBe(message.id);
    expect(document.activeElement).toBe(port());
    expect(button(text.start).disabled).toBe(false);
  },
);
it("names another shared session and offers replacement", async () => {
  current = { ...shareStatus("other-session"), title: "Earlier conversation" };
  const user = await dialog();
  expect(await screen.findByText(text.current("Earlier conversation"))).toBeTruthy();
  await user.click(button(text.replace));
  expect(share.start).toHaveBeenCalledOnce();
});
it("warns that restarting the current share makes a new link", async () => {
  current = shareStatus();
  const user = await dialog();
  expect(await screen.findByText(S.share.alreadyShared)).toBeTruthy();
  expect(screen.queryByText(text.start)).toBeNull();
  expect(screen.queryByText(text.replace)).toBeNull();
  await user.click(button(S.share.restart));
  expect(share.start).toHaveBeenCalledOnce();
});
it("resets the port on reopening and blocks duplicate starts", async () => {
  const user = await dialog();
  fireEvent.change(port(), { target: { value: "12345" } });
  await user.click(button(text.cancel));
  await user.click(button(text.label));
  expect(port().value).toBe("8765");
  const pending = deferred<Awaited<ReturnType<SessionShareBridge["start"]>>>();
  share.start.mockReturnValueOnce(pending.promise);
  await user.click(button(text.start));
  await user.click(button(text.start));
  expect(share.start).toHaveBeenCalledOnce();
  await act(async () => pending.resolve({ ok: true, value: shareStatus() }));
});
it.each(["save", "start"] as const)("rejects oversized HTML before %s IPC", async (kind) => {
  const value = session();
  value.messages[0].text = "x".repeat(MAX_EXPORT_BYTES);
  render(createElement(SessionShareControl, { session: value, disabled: false }));
  const user = userEvent.setup();
  await user.click(button(text.label));
  await user.click(button(text[kind]));
  expect(
    await screen.findByText(kind === "save" ? S.sessions.export.tooLarge : text.tooLarge),
  ).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  expect(share.start).not.toHaveBeenCalled();
});
it("loads the banner from status, copies, opens through links IPC, and stops", async () => {
  current = shareStatus();
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, "writeText");
  render(
    createElement(
      Fragment,
      null,
      createElement(SessionShareControl, { session: session(), disabled: false }),
      createElement(SessionShareBanner),
    ),
  );
  const announcement = screen.getByRole("status");
  const banner = await screen.findByRole("region", { name: S.share.region });
  expect(share.status).toHaveBeenCalledOnce();
  await user.click(within(banner).getByRole("button", { name: S.share.copy }));
  expect(copy).toHaveBeenCalledExactlyOnceWith(current!.url);
  expect(screen.getByText(S.share.copied).getAttribute("aria-live")).toBe("polite");
  await user.click(button(S.share.open));
  expect(openLink).toHaveBeenCalledExactlyOnceWith(shareStatus().url);
  await user.click(button(S.share.stop));
  expect(share.stop).toHaveBeenCalledOnce();
  expect(screen.queryByRole("region", { name: S.share.region })).toBeNull();
  expect(document.activeElement).toBe(button(text.label));
  expect(document.activeElement).not.toBe(document.body);
  expect(screen.getByRole("status")).toBe(announcement);
  expect(announcement.textContent).toBe(S.share.stopped);
});
it("focuses the main content after Stop when Share is disabled", async () => {
  current = shareStatus();
  const user = userEvent.setup();
  render(
    createElement(
      "main",
      null,
      createElement(SessionShareControl, { session: session(), disabled: true }),
      createElement(SessionShareBanner),
    ),
  );
  await screen.findByRole("region", { name: S.share.region });
  await user.click(button(S.share.stop));
  expect(document.activeElement).toBe(screen.getByRole("main"));
  expect(screen.getByRole("main").tabIndex).toBe(-1);
  expect(screen.getByRole("status").textContent).toBe(S.share.stopped);
});
it.each(["copy", "open", "stop"] as const)(
  "announces %s failures and retains the banner",
  async (kind) => {
    current = shareStatus();
    const user = userEvent.setup();
    if (kind === "copy")
      vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
    if (kind === "open") openLink.mockResolvedValueOnce({ ok: false, code: "storage" });
    if (kind === "stop") share.stop.mockResolvedValueOnce({ ok: false, code: "storage" });
    render(createElement(SessionShareBanner));
    await screen.findByRole("region", { name: S.share.region });
    await user.click(button(S.share[kind]));
    expect(await screen.findByText(S.share[`${kind}Error`])).toBeTruthy();
    expect(screen.getByRole("region", { name: S.share.region })).toBeTruthy();
  },
);
it("ignores stale initial status after a changed event and unsubscribes", async () => {
  const initial = deferred<Awaited<ReturnType<SessionShareBridge["status"]>>>();
  share.status.mockReturnValueOnce(initial.promise);
  const view = render(createElement(SessionShareBanner));
  const announcement = screen.getByRole("status");
  expect(announcement.textContent).toBe("");
  act(() => emit(shareStatus()));
  await act(async () => initial.resolve({ ok: true, value: null }));
  expect(screen.getByRole("region", { name: S.share.region })).toBeTruthy();
  expect(screen.getByRole("status")).toBe(announcement);
  expect(announcement.textContent).toBe(S.share.started);
  act(() => emit(null));
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.getByRole("status")).toBe(announcement);
  expect(announcement.textContent).toBe(S.share.stopped);
  view.unmount();
  expect(listeners.size).toBe(0);
});
it("shows a safe status load error", async () => {
  share.status.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(SessionShareBanner));
  expect(await screen.findByText(S.share.statusError)).toBeTruthy();
});
it("keeps the app-wide banner visible across routes until a stop event", async () => {
  const f = await installFakeBridge();
  f.emitShareChanged(shareStatus());
  render(createElement(App));
  await screen.findByRole("region", { name: S.share.region });
  expect(
    within(screen.getByRole("main")).getByRole("region", { name: S.share.region }),
  ).toBeTruthy();
  const user = userEvent.setup();
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await screen.findByText(S.sessions.empty);
  expect(screen.getByRole("region", { name: S.share.region })).toBeTruthy();
  await user.click(screen.getByRole("link", { name: S.nav.settings }));
  expect(screen.getByRole("region", { name: S.share.region })).toBeTruthy();
  await user.click(button(S.share.stop));
  expect(screen.queryByRole("region", { name: S.share.region })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("main"));
  expect(document.activeElement).not.toBe(document.body);
  expect(screen.getByRole("status", { name: S.share.region }).textContent).toBe(S.share.stopped);
});
