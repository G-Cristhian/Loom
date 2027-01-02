// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import EditorPane from "../ui/src/editor/editor-pane";
import type { EditorDirectory } from "../src/projects/editor.js";
import { S } from "../src/strings.js";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred } from "./agent-fixtures.js";
import { loadTheme } from "../ui/src/lib/theme";

vi.mock("../ui/src/editor/monaco", () => ({
  editorUri: (root: string, path: string) => `file://${root}/${path}`,
  languageForFile: (path: string) => (path.endsWith(".ts") ? "typescript" : "plaintext"),
}));
vi.mock("@monaco-editor/react", () => ({
  default: ({
    value,
    onChange,
    theme,
    language,
    path,
    options,
  }: {
    value: string;
    onChange: (value: string) => void;
    theme: string;
    language: string;
    path: string;
    options: unknown;
  }) =>
    createElement("textarea", {
      "aria-label": "Monaco fixture",
      value,
      "data-theme": theme,
      "data-language": language,
      "data-path": path,
      "data-options": JSON.stringify(options),
      onChange: (event: { target: { value: string } }) => onChange(event.target.value),
    }),
}));

let media: MediaQueryList;
let mediaChanged: (() => void) | undefined;
beforeEach(() => {
  media = {
    matches: false,
    addEventListener: vi.fn((_name, callback) => {
      mediaChanged = callback as () => void;
    }),
    removeEventListener: vi.fn(),
  } as unknown as MediaQueryList;
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => media),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});
const root: EditorDirectory = {
  kind: "directory",
  name: "fixture-folder",
  truncated: false,
  entries: [
    { name: "src", kind: "dir", pinned: false },
    { name: ".hidden", kind: "file", pinned: false },
    { name: "a.ts", kind: "file", pinned: true },
    { name: "b.txt", kind: "file", pinned: false },
  ],
};
const button = (name: string) =>
  screen.getByRole("button", { name: name === "a.ts" ? `a.ts ${S.editor.pinned}` : name });
const editor = () => screen.getByRole("textbox", { name: "Monaco fixture" }) as HTMLTextAreaElement;
async function fixture(listing = root) {
  const f = await installFakeBridge([], [{ type: "code", name: "App" }]);
  const project = { ...(await f.projectStore.list())[0], localPath: f.root };
  f.editor.list.mockResolvedValue({
    ok: true,
    value: {
      kind: "directory",
      name: "src",
      truncated: false,
      entries: [{ name: "nested.ts", kind: "file", pinned: false }],
    },
  });
  f.editor.read.mockImplementation(async (_id, path) => ({
    ok: true,
    value: {
      kind: "text",
      writable: true,
      content: `text of ${path}`,
      version: `version of ${path}`,
    },
  }));
  f.editor.write.mockResolvedValue({ ok: true, value: { ok: true, version: "saved-version" } });
  const unavailable = vi.fn();
  const props = { project, root: listing, onUnavailable: unavailable };
  const view = render(createElement(EditorPane, props));
  const open = async (name = "a.ts") => {
    await act(async () => fireEvent.click(button(name)));
  };
  return { ...f, ...view, project, props, unavailable, open };
}
const edit = (content: string) => fireEvent.change(editor(), { target: { value: content } });
const tick = async (ms = 500) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

it("starts empty, lazily expands folders once, toggles hidden files and marks pinned selections", async () => {
  const f = await fixture({ ...root, truncated: true });
  expect(screen.getByText(S.editor.noFile)).toBeTruthy();
  expect(screen.getByText(S.editor.noFileHint)).toBeTruthy();
  expect(screen.getByText(S.editor.moreFiles)).toBeTruthy();
  expect(screen.getByLabelText(S.editor.pinned).getAttribute("width")).toBe("10");
  expect(screen.queryByRole("button", { name: ".hidden" })).toBeNull();
  expect(f.editor.list).not.toHaveBeenCalled();
  await f.open("src");
  expect(f.editor.list).toHaveBeenCalledExactlyOnceWith("app", "src");
  expect(button("src").getAttribute("aria-expanded")).toBe("true");
  expect(button("nested.ts")).toBeTruthy();
  await f.open("src");
  await f.open("src");
  expect(f.editor.list).toHaveBeenCalledOnce();
  await f.open(S.editor.showHidden);
  expect(button(".hidden")).toBeTruthy();
  await f.open(S.editor.hideHidden);
  expect(screen.queryByRole("button", { name: ".hidden" })).toBeNull();
  await f.open();
  expect(button("a.ts").classList.contains("filetree-selected")).toBe(true);
  expect(button("a.ts").getAttribute("aria-current")).toBe("true");
  expect(editor().value).toBe("text of a.ts");
  expect(editor().dataset.language).toBe("typescript");
  expect(JSON.parse(editor().dataset.options!)).toMatchObject({
    readOnly: false,
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 13,
  });
  expect(screen.getByText(S.editor.saved).getAttribute("aria-live")).toBe("polite");
  expect(screen.getByRole("separator", { name: S.editor.resize }).tabIndex).toBe(0);
});
it("shows folder loading and retry after a folder read fails", async () => {
  const f = await fixture();
  const waiting = deferred<Awaited<ReturnType<typeof f.editor.list>>>();
  f.editor.list.mockReturnValueOnce(waiting.promise);
  await f.open("src");
  expect(screen.getByRole("status", { name: S.editor.loadingEditor })).toBeTruthy();
  await act(async () => waiting.resolve({ ok: false, code: "storage" }));
  expect(within(screen.getByRole("alert")).getByText(S.editor.treeError)).toBeTruthy();
  await f.open(S.common.retry);
  expect(button("nested.ts")).toBeTruthy();
});
it("shows a file read error with retry and never pairs old text with a new path", async () => {
  const f = await fixture();
  await f.open();
  const waiting = deferred<Awaited<ReturnType<typeof f.editor.read>>>();
  f.editor.read.mockReturnValueOnce(waiting.promise);
  await f.open("b.txt");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText("b.txt", { selector: ".editor-filename" })).toBeTruthy();
  await act(async () => waiting.resolve({ ok: false, code: "storage" }));
  expect(screen.getByText(S.editor.fileError)).toBeTruthy();
  await f.open(S.common.retry);
  expect(editor().value).toBe("text of b.txt");
});
it("ignores stale reads when another file is selected", async () => {
  const f = await fixture();
  const waiting = deferred<Awaited<ReturnType<typeof f.editor.read>>>();
  f.editor.read.mockReturnValueOnce(waiting.promise);
  await f.open();
  await f.open("b.txt");
  await act(async () =>
    waiting.resolve({
      ok: true,
      value: { kind: "text", writable: true, content: "stale", version: "stale" },
    }),
  );
  expect(editor().value).toBe("text of b.txt");
  expect(editor().dataset.path).toContain("b.txt");
});
it("debounces 500 ms after the last edit and saves only the newest pending text", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  edit("first");
  await tick(300);
  edit("second");
  await tick(499);
  expect(f.editor.write).not.toHaveBeenCalled();
  expect(screen.getByText(S.editor.saving)).toBeTruthy();
  await tick(1);
  expect(f.editor.write).toHaveBeenCalledExactlyOnceWith(
    "app",
    "a.ts",
    "second",
    "version of a.ts",
    false,
  );
  expect(screen.getByText(S.editor.saved)).toBeTruthy();
});
it("keeps only one save in flight and sends the latest edit with the new base version", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  const waiting = deferred<Awaited<ReturnType<typeof f.editor.write>>>();
  f.editor.write.mockReturnValueOnce(waiting.promise);
  edit("first");
  await tick();
  edit("second");
  await tick();
  edit("latest");
  expect(f.editor.write).toHaveBeenCalledTimes(1);
  await act(async () => waiting.resolve({ ok: true, value: { ok: true, version: "v2" } }));
  expect(f.editor.write).toHaveBeenCalledTimes(2);
  expect(f.editor.write).toHaveBeenLastCalledWith("app", "a.ts", "latest", "v2", false);
  expect(editor().value).toBe("latest");
  expect(screen.getByText(S.editor.saved)).toBeTruthy();
});
it("flushes pending saves before switching files, including edits made while the flush waits", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  const waiting = deferred<Awaited<ReturnType<typeof f.editor.write>>>();
  f.editor.write.mockReturnValueOnce(waiting.promise);
  edit("first");
  await f.open("b.txt");
  expect(f.editor.write).toHaveBeenCalledOnce();
  expect(f.editor.read).toHaveBeenCalledOnce();
  expect(editor().value).toBe("first");
  edit("latest");
  await act(async () => waiting.resolve({ ok: true, value: { ok: true, version: "v2" } }));
  expect(f.editor.write).toHaveBeenLastCalledWith("app", "a.ts", "latest", "v2", false);
  expect(editor().value).toBe("text of b.txt");
});
it("flushes on unmount and retains a failed draft when the pane is reopened", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  f.editor.write.mockResolvedValueOnce({ ok: false, code: "storage" });
  edit("unsaved draft");
  await act(async () => f.unmount());
  expect(f.editor.write).toHaveBeenCalledExactlyOnceWith(
    "app",
    "a.ts",
    "unsaved draft",
    "version of a.ts",
    false,
  );
  render(createElement(EditorPane, f.props));
  await f.open();
  expect(editor().value).toBe("unsaved draft");
  expect(within(screen.getByRole("alert")).getByText(S.editor.saveError)).toBeTruthy();
  await f.open(S.common.retry);
  expect(screen.getByText(S.editor.saved)).toBeTruthy();
});
it("pauses on conflict, restores the draft after switching files, and Reload drops it", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  f.editor.write.mockResolvedValueOnce({
    ok: true,
    value: { conflict: true, version: "external" },
  });
  edit("mine");
  await tick();
  expect(within(screen.getByRole("alert")).getByText(S.editor.conflict)).toBeTruthy();
  edit("more mine");
  await tick(1000);
  expect(f.editor.write).toHaveBeenCalledOnce();
  await f.open("b.txt");
  expect(editor().value).toBe("text of b.txt");
  await f.open();
  expect(editor().value).toBe("more mine");
  expect(within(screen.getByRole("alert")).getByText(S.editor.conflict)).toBeTruthy();
  expect(f.editor.write).toHaveBeenCalledOnce();
  f.editor.read.mockResolvedValueOnce({
    ok: true,
    value: { kind: "text", writable: true, content: "disk text", version: "external" },
  });
  await f.open(S.editor.reload);
  expect(editor().value).toBe("disk text");
  expect(screen.queryByRole("alert")).toBeNull();
  edit("after reload");
  await tick();
  expect(f.editor.write).toHaveBeenLastCalledWith("app", "a.ts", "after reload", "external", false);
});
it("Keep mine forces only the chosen save and resumes normal autosave", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  f.editor.write.mockResolvedValueOnce({
    ok: true,
    value: { conflict: true, version: "external" },
  });
  edit("mine");
  await tick();
  await f.open(S.editor.keepMine);
  expect(f.editor.write).toHaveBeenLastCalledWith("app", "a.ts", "mine", "version of a.ts", true);
  edit("more");
  await tick();
  expect(f.editor.write).toHaveBeenLastCalledWith("app", "a.ts", "more", "saved-version", false);
});
it("retains local text when Reload fails and allows another Reload", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  f.editor.write.mockResolvedValueOnce({
    ok: true,
    value: { conflict: true, version: "external" },
  });
  edit("mine");
  await tick();
  f.editor.read.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.open(S.editor.reload);
  expect(editor().value).toBe("mine");
  expect(screen.getByText(S.editor.fileError)).toBeTruthy();
  await f.open(S.editor.reload);
  expect(editor().value).toBe("text of a.ts");
});
it("keeps edits on a save error, pauses until Retry, and saves the latest text", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  f.editor.write.mockResolvedValueOnce({ ok: false, code: "storage" });
  edit("mine");
  await tick();
  expect(editor().value).toBe("mine");
  expect(within(screen.getByRole("alert")).getByText(S.editor.saveError)).toBeTruthy();
  edit("newest");
  await tick(1000);
  expect(f.editor.write).toHaveBeenCalledOnce();
  await f.open(S.common.retry);
  expect(f.editor.write).toHaveBeenLastCalledWith(
    "app",
    "a.ts",
    "newest",
    "version of a.ts",
    false,
  );
});
it.each(["binary", "tooLarge"] as const)(
  "shows the %s notice without creating an editable document or saving",
  async (kind) => {
    const f = await fixture();
    f.editor.read.mockResolvedValueOnce({ ok: true, value: { kind } });
    await f.open();
    vi.useFakeTimers();
    await tick(1000);
    expect(
      screen.getByText(kind === "binary" ? S.editor.binaryFile : S.editor.tooLarge),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(f.editor.write).not.toHaveBeenCalled();
    await f.open("b.txt");
    expect(f.editor.write).not.toHaveBeenCalled();
  },
);
it.each(["light", "dark", "auto"] as const)(
  "maps %s theme and follows auto media changes with listener cleanup",
  async (theme) => {
    const f = await fixture();
    f.settings.get.mockResolvedValue({ ok: true, value: { theme } });
    await act(async () => loadTheme());
    await f.open();
    expect(editor().dataset.theme).toBe(theme === "dark" ? "loom-dark" : "loom-light");
    if (theme === "auto") {
      await act(async () => {
        Object.assign(media, { matches: true });
        mediaChanged!();
      });
      expect(editor().dataset.theme).toBe("loom-dark");
      f.unmount();
      expect(media.removeEventListener).toHaveBeenCalledWith("change", mediaChanged);
    } else expect(media.addEventListener).not.toHaveBeenCalled();
  },
);
it.each(["list", "read", "write"] as const)(
  "reports a root that becomes unavailable during %s",
  async (method) => {
    const f = await fixture();
    f.editor[method].mockResolvedValue({ ok: true, value: { kind: "unavailable" } });
    if (method === "list") await f.open("src");
    else {
      await f.open();
      if (method === "write") {
        vi.useFakeTimers();
        edit("mine");
        await tick();
      }
    }
    expect(f.unavailable).toHaveBeenCalledOnce();
  },
);

it("switches away from a failed save and restores its draft and error without an automatic write", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  f.editor.write.mockResolvedValueOnce({ ok: false, code: "storage" });
  edit("unsaved draft");
  await f.open("b.txt");
  expect(editor().value).toBe("text of b.txt");
  await f.open();
  expect(editor().value).toBe("unsaved draft");
  expect(within(screen.getByRole("alert")).getByText(S.editor.saveError)).toBeTruthy();
  await tick(1000);
  expect(f.editor.write).toHaveBeenCalledOnce();
  await f.open(S.common.retry);
  expect(screen.getByText(S.editor.saved)).toBeTruthy();
});

it("Reload after a save error reads disk and drops the draft", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  f.editor.write.mockResolvedValueOnce({ ok: false, code: "storage" });
  edit("unsaved draft");
  await tick();
  await f.open(S.editor.reload);
  expect(editor().value).toBe("text of a.ts");
  expect(screen.queryByRole("alert")).toBeNull();
  await f.open("b.txt");
  await f.open();
  expect(editor().value).toBe("text of a.ts");
  expect(f.editor.write).toHaveBeenCalledOnce();
});

it.each(["deleted", "tooLarge", "binary"] as const)(
  "offers Reload after a save finds the file %s, preserving the draft across switches",
  async (kind) => {
    const f = await fixture();
    await f.open();
    vi.useFakeTimers();
    f.editor.write.mockResolvedValueOnce({ ok: true, value: { kind: "notEditable" } });
    edit("unsaved draft");
    await tick();
    expect(within(screen.getByRole("alert")).getByText(S.editor.notEditable)).toBeTruthy();
    await f.open("b.txt");
    expect(editor().value).toBe("text of b.txt");
    await f.open();
    expect(editor().value).toBe("unsaved draft");
    expect(within(screen.getByRole("alert")).getByText(S.editor.notEditable)).toBeTruthy();
    await tick(1000);
    expect(f.editor.write).toHaveBeenCalledOnce();
    f.editor.read.mockResolvedValueOnce(
      kind === "deleted" ? { ok: false, code: "storage" } : { ok: true, value: { kind } },
    );
    await f.open(S.editor.reload);
    if (kind === "deleted") expect(screen.getByText(S.editor.fileError)).toBeTruthy();
    else {
      expect(
        screen.getByText(kind === "binary" ? S.editor.binaryFile : S.editor.tooLarge),
      ).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
    }
    expect(f.editor.write).toHaveBeenCalledOnce();
  },
);

it("retries the preserved draft after an unavailable folder returns and the pane reopens", async () => {
  const f = await fixture();
  await f.open();
  vi.useFakeTimers();
  f.editor.write.mockResolvedValueOnce({ ok: true, value: { kind: "unavailable" } });
  edit("unsaved draft");
  await tick();
  expect(f.unavailable).toHaveBeenCalledOnce();
  f.unmount();
  render(createElement(EditorPane, f.props));
  await f.open();
  expect(editor().value).toBe("unsaved draft");
  expect(within(screen.getByRole("alert")).getByText(S.editor.saveError)).toBeTruthy();
  expect(f.unavailable).toHaveBeenCalledOnce();
  expect(f.editor.write).toHaveBeenCalledOnce();
  await f.open(S.common.retry);
  expect(f.editor.write).toHaveBeenLastCalledWith(
    "app",
    "a.ts",
    "unsaved draft",
    "version of a.ts",
    false,
  );
  expect(screen.getByText(S.editor.saved)).toBeTruthy();
  expect(f.unavailable).toHaveBeenCalledOnce();
});

it("sets Monaco readOnly and never changes or saves a non-writable document", async () => {
  const f = await fixture();
  f.editor.read.mockResolvedValueOnce({
    ok: true,
    value: { kind: "text", content: "read-only text", version: "v1", writable: false },
  });
  await f.open();
  vi.useFakeTimers();
  expect(JSON.parse(editor().dataset.options!).readOnly).toBe(true);
  expect(screen.getByText(S.editor.readOnly)).toBeTruthy();
  edit("attempted edit");
  await tick(1000);
  expect(editor().value).toBe("read-only text");
  await f.open("b.txt");
  f.unmount();
  expect(f.editor.write).not.toHaveBeenCalled();
});
