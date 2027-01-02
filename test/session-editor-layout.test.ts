// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionsScreen } from "../ui/src/sessions/sessions-screen";
import { S } from "../src/strings.js";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred, savedAgent } from "./agent-fixtures.js";

const { pane } = vi.hoisted(() => ({ pane: vi.fn() }));
vi.mock("../ui/src/editor/editor-pane", () => ({
  default: (props: { project: { id: string }; onUnavailable: () => void }) => {
    pane(props);
    return createElement("button", { onClick: props.onUnavailable }, "Editor fixture");
  },
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});
async function fixture(localPath?: string, id?: string, withProject = true) {
  const f = await installFakeBridge(
    [savedAgent()],
    [{ type: "code", name: "App", ...(localPath ? { localPath } : {}) }],
  );
  const session = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Hello",
    ...(withProject ? { projectId: "app" } : {}),
  });
  const projects = await f.projectStore.list();
  const props = {
    id: id ?? session.id,
    agents: [savedAgent()],
    projects,
    templates: [],
    loadingResources: false,
    resourcesError: false,
    turns: {},
    navigate: vi.fn(),
  };
  const open = () => render(createElement(SessionsScreen, props));
  return { ...f, props, open, session };
}
it.each([undefined, "", "   "])(
  "keeps a project with localPath %j chat-only without loading the lazy editor",
  async (path) => {
    const f = await fixture(path);
    f.open();
    expect(await screen.findByRole("heading", { name: f.session.title })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: S.sessions.message })).toBeTruthy();
    expect(screen.queryByRole("separator")).toBeNull();
    expect(f.editor.list).not.toHaveBeenCalled();
    expect(pane).not.toHaveBeenCalled();
  },
);
it("keeps sessions without a project chat-only", async () => {
  const f = await fixture("/fixture", undefined, false);
  f.open();
  await screen.findByRole("heading", { name: f.session.title });
  expect(f.editor.list).not.toHaveBeenCalled();
  expect(pane).not.toHaveBeenCalled();
});
it("keeps the new-session launcher unchanged", async () => {
  const f = await fixture("/fixture", "new");
  f.open();
  expect(await screen.findByRole("heading", { name: S.sessions.launcher })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: S.sessions.project })).toBeTruthy();
  expect(f.editor.list).not.toHaveBeenCalled();
  expect(pane).not.toHaveBeenCalled();
});
it("checks the root before loading the editor, and unavailable roots remain chat-only", async () => {
  const f = await fixture("/fixture");
  f.editor.list.mockResolvedValue({ ok: true, value: { kind: "unavailable" } });
  f.open();
  await screen.findByRole("heading", { name: f.session.title });
  await act(async () => {});
  expect(f.editor.list).toHaveBeenCalledExactlyOnceWith("app", "");
  expect(screen.queryByRole("separator")).toBeNull();
  expect(pane).not.toHaveBeenCalled();
});
it("renders a valid project beside chat with an accessible separator, and handles later unavailability", async () => {
  const f = await fixture("/fixture");
  f.editor.list.mockResolvedValue({
    ok: true,
    value: { kind: "directory", name: "fixture", entries: [], truncated: false },
  });
  f.open();
  const editor = await screen.findByRole("button", { name: "Editor fixture" });
  expect(screen.getByRole("heading", { name: f.session.title })).toBeTruthy();
  expect(screen.getByRole("separator", { name: S.editor.resize }).tabIndex).toBe(0);
  expect(screen.getByRole("complementary", { name: S.sessions.list })).toBeTruthy();
  await act(async () => fireEvent.click(editor));
  expect(screen.queryByRole("separator")).toBeNull();
  expect(screen.getByRole("textbox", { name: S.sessions.message })).toBeTruthy();
});
it("keeps the unsent chat draft while the editor appears or becomes unavailable", async () => {
  const f = await fixture("/fixture");
  const waiting = deferred<Awaited<ReturnType<typeof f.editor.list>>>();
  f.editor.list.mockReturnValue(waiting.promise);
  f.open();
  const composer = await screen.findByRole("textbox", { name: S.sessions.message });
  fireEvent.change(composer, { target: { value: "Unsent chat draft" } });
  await act(async () =>
    waiting.resolve({
      ok: true,
      value: { kind: "directory", name: "fixture", entries: [], truncated: false },
    }),
  );
  const editor = await screen.findByRole("button", { name: "Editor fixture" });
  expect(
    (screen.getByRole("textbox", { name: S.sessions.message }) as HTMLTextAreaElement).value,
  ).toBe("Unsent chat draft");
  await act(async () => fireEvent.click(editor));
  expect(
    (screen.getByRole("textbox", { name: S.sessions.message }) as HTMLTextAreaElement).value,
  ).toBe("Unsent chat draft");
});
it("retries root listing errors before loading the editor", async () => {
  const f = await fixture("/fixture");
  f.editor.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  f.open();
  expect(await screen.findByText(S.editor.treeError)).toBeTruthy();
  expect(pane).not.toHaveBeenCalled();
  f.editor.list.mockResolvedValue({
    ok: true,
    value: { kind: "directory", name: "fixture", entries: [], truncated: false },
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: S.common.retry })));
  expect(await screen.findByRole("button", { name: "Editor fixture" })).toBeTruthy();
});
