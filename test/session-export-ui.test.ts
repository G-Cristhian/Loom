// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SessionExportControl } from "../ui/src/sessions/session-export-control";
import { MAX_EXPORT_BYTES, sessionMarkdown } from "../src/sessions/session-export.js";
import { SessionChat } from "../ui/src/sessions/session-chat";
import type { SessionBridge } from "../src/sessions/bridge.js";
import { S } from "../src/strings.js";
import { deferred } from "./agent-fixtures.js";
import { exportSession } from "./session-export-fixtures.js";

const save = vi.fn<SessionBridge["export"]>();
beforeAll(async () => {
  await import("../ui/src/sessions/session-export-html");
});
beforeEach(() => {
  save.mockReset().mockResolvedValue({ ok: true, value: { canceled: false } });
  vi.stubGlobal("loom", { sessions: { export: save } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function chat(overrides: Partial<Parameters<typeof SessionChat>[0]> = {}) {
  const session = exportSession();
  session.messages = session.messages.slice(0, 2);
  const props = {
    session,
    agentsReady: false,
    sending: false,
    error: false,
    onSend: vi.fn(async () => true),
    ...overrides,
  };
  return { ...render(createElement(SessionChat, props)), props, user: userEvent.setup() };
}
const control = () =>
  screen.getByRole("combobox", { name: S.sessions.export.format }) as HTMLSelectElement;

const button = () =>
  screen.getByRole("button", { name: S.sessions.export.label }) as HTMLButtonElement;

it("offers Export with all three formats in the session header", () => {
  chat();
  expect(control().closest("header")).toBeTruthy();
  expect(control().disabled).toBe(false);
  expect(button().disabled).toBe(false);
  expect(control().value).toBe("md");
  expect([...control().options].map((option) => option.text)).toEqual(
    Object.values(S.sessions.export.formats),
  );
  expect(save).not.toHaveBeenCalled();
});
it.each(["streaming", "empty", "sending"])("disables Export while %s", (kind) => {
  const session = exportSession();
  if (kind === "empty") session.messages = [];
  chat({
    session,
    ...(kind === "streaming" ? { turn: { running: true, text: "In progress" } } : {}),
    sending: kind === "sending",
  });
  expect(control().disabled).toBe(true);
  expect(button().disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();
});
it("enables Export when streaming finishes", () => {
  const view = chat({ turn: { running: true, text: "Reply" } });
  expect(control().disabled).toBe(true);
  view.rerender(createElement(SessionChat, { ...view.props, turn: { running: false, text: "" } }));
  expect(control().disabled).toBe(false);
});
it.each(["md", "html", "pdf"] as const)(
  "builds %s content, calls IPC, and announces success",
  async (format) => {
    const f = chat();
    await f.user.selectOptions(control(), format);
    await f.user.click(button());
    expect(await screen.findByText(S.sessions.export.success)).toHaveProperty(
      "textContent",
      "Exported.",
    );
    expect(save).toHaveBeenCalledOnce();
    const input = save.mock.calls[0][0];
    expect(input).toMatchObject({ format, sessionId: f.props.session.id });
    expect(input.content.startsWith(format === "md" ? "# A conversation" : "<!doctype html>")).toBe(
      true,
    );
    expect(input.content).toContain("keep this spacing");
    if (format !== "md") expect(input.content).toContain("<h3>Answer</h3>");
    expect(screen.getByText(S.sessions.export.success).getAttribute("aria-live")).toBe("polite");
    expect(control().disabled).toBe(false);
    expect(control().value).toBe(format);
  },
);
it("shows nothing on cancellation and clears a previous success", async () => {
  const f = chat();
  await f.user.click(button());
  await screen.findByText(S.sessions.export.success);
  save.mockResolvedValueOnce({ ok: true, value: { canceled: true } });
  await f.user.click(button());
  await waitFor(() => expect(button().getAttribute("aria-busy")).toBe("false"));
  expect(save).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(S.sessions.export.success)).toBeNull();
  expect(screen.queryByText(S.sessions.export.error)).toBeNull();
});
it.each(["storage", "rejection"])("shows a short error on %s and allows retry", async (failure) => {
  const f = chat();
  if (failure === "storage") save.mockResolvedValueOnce({ ok: false, code: "storage" });
  else save.mockRejectedValueOnce(new Error("private file path"));
  await f.user.click(button());
  expect(await screen.findByText(S.sessions.export.error)).toBeTruthy();
  expect(screen.queryByText("private file path")).toBeNull();
  expect(control().disabled).toBe(false);
  await f.user.click(button());
  await screen.findByText(S.sessions.export.success);
  expect(screen.queryByText(S.sessions.export.error)).toBeNull();
});
it("changes format without starting an export", async () => {
  const f = chat();
  await f.user.selectOptions(control(), "pdf");
  expect(control().value).toBe("pdf");
  expect(save).not.toHaveBeenCalled();
});
it.each(["success", "cancel", "failure"])(
  "blocks duplicate exports and keeps button focus after %s",
  async (outcome) => {
    const f = chat();
    const result = deferred<Awaited<ReturnType<SessionBridge["export"]>>>();
    save.mockReturnValueOnce(result.promise);
    await f.user.click(button());
    expect(button().disabled).toBe(false);
    expect(control().disabled).toBe(false);
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button());
    await f.user.click(button());
    expect(save).toHaveBeenCalledOnce();
    await act(async () => {
      result.resolve(
        outcome === "failure"
          ? { ok: false, code: "storage" }
          : { ok: true, value: { canceled: outcome === "cancel" } },
      );
    });
    expect(button().getAttribute("aria-busy")).toBe("false");
    expect(button().disabled).toBe(false);
    expect(document.activeElement).toBe(button());
  },
);
it.each(["md", "html", "pdf"] as const)(
  "rejects oversized %s content in the renderer before IPC",
  async (format) => {
    const session = exportSession();
    session.messages = [{ ...session.messages[0], text: "é".repeat(MAX_EXPORT_BYTES / 2) }];
    render(createElement(SessionExportControl, { session, disabled: false }));
    const user = userEvent.setup();
    await user.selectOptions(control(), format);
    await user.click(button());
    expect(await screen.findByText(S.sessions.export.tooLarge)).toHaveProperty(
      "textContent",
      "This session is too large to export.",
    );
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByText(S.sessions.export.error)).toBeNull();
    expect(button().getAttribute("aria-busy")).toBe("false");
  },
);
it("accepts renderer content of exactly 20 MiB", async () => {
  const session = exportSession();
  session.messages = [{ ...session.messages[0], text: "" }];
  const overhead = new Blob([sessionMarkdown(session, new Date())]).size;
  session.messages[0].text = "x".repeat(MAX_EXPORT_BYTES - overhead);
  render(createElement(SessionExportControl, { session, disabled: false }));
  await userEvent.setup().click(button());
  await screen.findByText(S.sessions.export.success);
  expect(save).toHaveBeenCalledOnce();
  expect(new Blob([save.mock.calls[0][0].content]).size).toBe(MAX_EXPORT_BYTES);
});
