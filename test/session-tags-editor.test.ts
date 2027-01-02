// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SessionTags } from "../ui/src/sessions/session-tags";
import { sessionSummary, type SessionSummary } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred } from "./agent-fixtures.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
async function fixture(tags: string[] = [], summaries: SessionSummary[] = []) {
  const f = await installFakeBridge();
  const created = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    projectId: "project",
    text: "Hello",
  });
  const saved = await f.sessionStore.setTags(created.id, tags);
  const onSaved = vi.fn();
  const view = render(createElement(SessionTags, { session: saved, sessions: summaries, onSaved }));
  return { ...f, saved, onSaved, ...view };
}
const input = () => screen.getByRole("combobox", { name: S.sessions.tags.add }) as HTMLInputElement;
const enter = (text: string, key = "Enter") => {
  fireEvent.change(input(), { target: { value: text } });
  fireEvent.keyDown(input(), { key });
};
const removed = (tag: string) =>
  screen.queryByRole("button", { name: S.sessions.tags.remove(tag) });
const options = () =>
  [...document.querySelectorAll("datalist option")].map((option) => option.getAttribute("value"));

it.each(["Enter", ","])(
  "adds with %s, normalizes text, saves immediately and keeps input focus",
  async (key) => {
    const f = await fixture();
    input().focus();
    enter(" Client   X ", key);
    await waitFor(() => expect(f.onSaved).toHaveBeenCalledOnce());
    expect(f.sessions.setTags).toHaveBeenCalledExactlyOnceWith(f.saved.id, ["Client X"]);
    expect(removed("Client X")).toBeTruthy();
    expect(input().value).toBe("");
    expect(document.activeElement).toBe(input());
    expect(screen.getByRole("status").textContent).toBe("Tag added.");
    expect(input().placeholder).toBe(S.sessions.tags.placeholder);
  },
);
it("removes a badge and moves focus into the input without deleting on empty Backspace", async () => {
  const f = await fixture(["draft", "bug"]);
  await userEvent.setup().click(removed("draft")!);
  await waitFor(() => expect(f.onSaved).toHaveBeenCalledOnce());
  expect(document.activeElement).toBe(input());
  expect(screen.getByRole("status").textContent).toBe("Tag removed.");
  expect(removed("draft")).toBeNull();
  expect(removed("bug")).toBeTruthy();
  fireEvent.keyDown(input(), { key: "Backspace" });
  expect(f.sessions.setTags).toHaveBeenCalledExactlyOnceWith(f.saved.id, ["bug"]);
});
it.each([
  [" DRAFT ", "duplicate"],
  ["x".repeat(33), "tooLong"],
  ["bad,tag", "characters"],
  ["bad\ttag", "characters"],
  [" ", "empty"],
] as const)("keeps refused input %j and explains %s", async (text, reason) => {
  const f = await fixture(["Draft"]);
  enter(text);
  expect(screen.getByRole("status").textContent).toBe(S.sessions.tags[reason]);
  expect(input().value).toBe(text);
  expect(f.sessions.setTags).not.toHaveBeenCalled();
});
it("refuses a 21st tag without clearing the input", async () => {
  const f = await fixture(Array.from({ length: 20 }, (_, i) => `tag-${i}`));
  enter("new");
  expect(screen.getByRole("status").textContent).toBe(S.sessions.tags.limit);
  expect(input().value).toBe("new");
  expect(f.sessions.setTags).not.toHaveBeenCalled();
});
it.each(["add", "remove"])(
  "restores previous tags after a failed %s and allows retry",
  async (operation) => {
    const f = await fixture(["draft"]);
    f.sessions.setTags.mockResolvedValueOnce({ ok: false, code: "storage" });
    if (operation === "add") enter("bug");
    else fireEvent.click(removed("draft")!);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(S.sessions.tags.saveError),
    );
    expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
    expect(removed("draft")).toBeTruthy();
    expect(removed("bug")).toBeNull();
    expect(f.onSaved).not.toHaveBeenCalled();
    if (operation === "add") {
      expect(input().value).toBe("bug");
      fireEvent.keyDown(input(), { key: "Enter" });
    } else fireEvent.click(removed("draft")!);
    await waitFor(() => expect(f.onSaved).toHaveBeenCalledOnce());
  },
);
it("blocks re-entry until saving completes, even across new session props during a reply", async () => {
  const f = await fixture(["draft"]);
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.setTags>>>();
  f.sessions.setTags.mockReturnValueOnce(pending.promise);
  enter("bug");
  fireEvent.keyDown(input(), { key: "," });
  fireEvent.click(removed("draft")!);
  expect(f.sessions.setTags).toHaveBeenCalledOnce();
  expect(input().readOnly).toBe(true);
  f.rerender(
    createElement(SessionTags, {
      session: { ...f.saved, tags: [...f.saved.tags!], messages: [] },
      sessions: [],
      onSaved: f.onSaved,
    }),
  );
  expect(removed("bug")).toBeTruthy();
  await act(async () =>
    pending.resolve({ ok: true, value: { ...f.saved, tags: ["draft", "bug"] } }),
  );
  expect(input().readOnly).toBe(false);
  expect(removed("bug")).toBeTruthy();
});
it("suggests only other sessions with the same agent or project, ranked by frequency then alphabetically", async () => {
  const f = await fixture(["DRAFT"]);
  const summary = (
    id: string,
    tags: string[],
    agentId = "ada",
    projectId?: string,
  ): SessionSummary => ({ ...sessionSummary(f.saved), id, agentId, projectId, tags });
  const sessions = [
    summary(f.saved.id, ["current-only"]),
    summary("one", ["draft", "Zebra", "Alpha", "Common"]),
    summary("two", ["common", "Project"], "other", "project"),
    summary("three", ["unrelated"], "other", "elsewhere"),
    summary("four", ["no-project"], "other"),
    summary("five", ["zebra"]),
    summary("six", ["COMMON"]),
  ];
  f.rerender(createElement(SessionTags, { session: f.saved, sessions }));
  expect(options()).toEqual(["Common", "Zebra", "Alpha", "Project"]);
  expect(input().getAttribute("list")).toBe(document.querySelector("datalist")!.id);
  enter("common");
  await waitFor(() => expect(input().value).toBe(""));
  expect(options()).toEqual(["Zebra", "Alpha", "Project"]);
});
it("caps suggestions at 20 and does not treat absent projects as a shared project", async () => {
  const f = await fixture();
  const tags = Array.from({ length: 25 }, (_, i) => `tag-${String(i).padStart(2, "0")}`);
  const summary = sessionSummary(f.saved);
  f.rerender(
    createElement(SessionTags, {
      session: { ...f.saved, projectId: undefined },
      sessions: [
        { ...summary, id: "one", tags: tags.slice(0, 20) },
        { ...summary, id: "two", tags: tags.slice(20) },
        { ...summary, id: "other", agentId: "other", projectId: undefined, tags: ["excluded"] },
      ],
    }),
  );
  expect(options()).toEqual(tags.slice(0, 20));
});
it("does not submit an IME composition", async () => {
  const f = await fixture();
  fireEvent.change(input(), { target: { value: "draft" } });
  fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
  expect(f.sessions.setTags).not.toHaveBeenCalled();
  expect(input().value).toBe("draft");
});

it("announces a repeated duplicate refusal again without clearing the input", async () => {
  const f = await fixture(["bug"]);
  enter("BUG");
  const status = screen.getByRole("status");
  const firstMessage = status.firstChild;
  expect(status.textContent).toBe(S.sessions.tags.duplicate);
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(status.textContent).toBe(S.sessions.tags.duplicate);
  expect(status.firstChild).not.toBe(firstMessage);
  expect(status.getAttribute("aria-live")).toBe("polite");
  expect(input().value).toBe("BUG");
  expect(f.sessions.setTags).not.toHaveBeenCalled();
});
it.each(["\u200b", "bug\u200b"])(
  "refuses invisible format characters in %j before saving",
  async (text) => {
    const f = await fixture(["bug"]);
    enter(text);
    expect(screen.getByRole("status").textContent).toBe(S.sessions.tags.characters);
    expect(input().value).toBe(text);
    expect(f.sessions.setTags).not.toHaveBeenCalled();
  },
);
