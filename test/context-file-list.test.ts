// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { agentPath, projectPath } from "../ui/src/lib/hash-router";
import { MAX_CONTEXT_BYTES, MAX_CONTEXT_FILES } from "../src/context-files.js";
import { S } from "../src/strings.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const list = () => within(screen.getByRole("region", { name: S.contextFiles.title }));
describe.each(["agent", "project"] as const)("%s context list", (scope) => {
  async function fixture() {
    const f = await installFakeBridge([savedAgent()], [{ type: "other", name: "Plan" }]);
    const id = scope === "agent" ? "ada" : "plan";
    const bridge = scope === "agent" ? f : f.projects;
    const store = scope === "agent" ? f.store : f.projectStore;
    const open = async () => {
      location.hash = (scope === "agent" ? agentPath : projectPath)(id);
      render(createElement(App));
      await screen.findByRole("region", { name: S.contextFiles.title });
    };
    const file = async (name: string, content = "Text") => {
      const path = join(f.root, name);
      await fs.writeFile(path, content);
      return path;
    };
    return { ...f, id, bridge, store, open, file };
  }

  it("shows the empty hint and accessible add button", async () => {
    const f = await fixture();
    await f.open();
    expect(await screen.findByText(S.contextFiles.empty)).toBeTruthy();
    const add = screen.getByRole("button", { name: S.contextFiles.add });
    expect((add as HTMLButtonElement).disabled).toBe(false);
    expect(f.contextFiles.status).toHaveBeenCalledExactlyOnceWith(scope, f.id);
  });

  it("shows path tooltips, missing and unreadable badges, and large badges only above 500 KB", async () => {
    const f = await fixture();
    const missing = await f.file("missing.md");
    const large = await f.file("large.md", "x".repeat(MAX_CONTEXT_BYTES + 1));
    const boundary = await f.file("boundary.md", "x".repeat(MAX_CONTEXT_BYTES));
    const unreadable = join(f.root, "directory");
    await fs.mkdir(unreadable);
    await f.store.updateContextFiles(f.id, async () => [missing, large, boundary, unreadable]);
    await fs.unlink(missing);
    await f.open();
    expect(await screen.findByText(S.contextFiles.notFound)).toBeTruthy();
    expect(screen.getByText(S.contextFiles.large)).toBeTruthy();
    const rows = list().getAllByRole("listitem");
    for (const [i, path] of [missing, large, boundary, unreadable].entries()) {
      const label = within(rows[i]).getByText(path);
      expect(label.getAttribute("title")).toBe(path);
      const remove = within(rows[i]).getByRole("button", { name: S.contextFiles.remove });
      expect((remove as HTMLButtonElement).disabled).toBe(false);
    }
    expect(within(rows[0]).getByText(S.contextFiles.notFound)).toBeTruthy();
    expect(within(rows[1]).getByText(S.contextFiles.large)).toBeTruthy();
    expect(within(rows[2]).queryByText(S.contextFiles.large)).toBeNull();
    expect(within(rows[3]).getByText(S.contextFiles.unreadable)).toBeTruthy();
    expect(within(rows[3]).queryByText(S.contextFiles.notFound)).toBeNull();
    expect(f.contextFiles.status).toHaveBeenCalledExactlyOnceWith(scope, f.id);
  });

  it("adds picker selections, removes exact paths and refreshes status after each action and remount", async () => {
    const f = await fixture();
    const path = await f.file("brief.md");
    await f.open();
    await screen.findByText(S.contextFiles.empty);
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] });
    await user.click(screen.getByRole("button", { name: S.contextFiles.add }));
    expect(await screen.findByText(path)).toBeTruthy();
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: S.contextFiles.remove }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(f.bridge.addContextFiles).toHaveBeenCalledExactlyOnceWith(f.id);
    expect(f.bridge.list).toHaveBeenCalledOnce();
    const saved = await f.bridge.addContextFiles.mock.results[0].value;
    if (scope === "agent" && saved.ok) {
      expect(screen.getByRole("main").querySelector("time")?.getAttribute("datetime")).toBe(
        saved.value.updatedAt,
      );
    }
    expect(f.contextFiles.status).toHaveBeenLastCalledWith(scope, f.id);
    await user.click(screen.getByRole("button", { name: S.contextFiles.remove }));
    expect(await screen.findByText(S.contextFiles.empty)).toBeTruthy();
    expect(f.bridge.removeContextFile).toHaveBeenCalledExactlyOnceWith(f.id, path);
    await waitFor(() => expect(f.contextFiles.status).toHaveBeenCalledTimes(3));
    cleanup();
    await f.open();
    await screen.findByText(S.contextFiles.empty);
    await waitFor(() => expect(f.contextFiles.status).toHaveBeenCalledTimes(4));
  });

  it.each(["add", "remove"] as const)(
    "guards repeated %s clicks and shows a safe error with a working retry",
    async (action) => {
      const f = await fixture();
      const path = await f.file("brief.md");
      if (action === "remove") await f.store.updateContextFiles(f.id, async () => [path]);
      await f.open();
      await waitFor(() =>
        expect(
          (screen.getByRole("button", { name: S.contextFiles.add }) as HTMLButtonElement).disabled,
        ).toBe(false),
      );
      const pending = deferred<{ ok: false; code: "storage" }>();
      const method = action === "add" ? f.bridge.addContextFiles : f.bridge.removeContextFile;
      method.mockReturnValueOnce(pending.promise);
      const button = screen.getByRole("button", {
        name: S.contextFiles[action],
      }) as HTMLButtonElement;
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(method).toHaveBeenCalledOnce();
      expect(button.disabled).toBe(true);
      await act(async () => pending.resolve({ ok: false, code: "storage" }));
      expect((await screen.findByRole("alert")).textContent).toBe(
        action === "add" ? S.contextFiles.addError : S.contextFiles.removeError,
      );
      expect(button.disabled).toBe(false);
      if (action === "add")
        f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] });
      await userEvent.setup().click(button);
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(await screen.findByText(action === "add" ? path : S.contextFiles.empty)).toBeTruthy();
      expect(method).toHaveBeenCalledTimes(2);
    },
  );

  it("reports a failed status refresh without presenting an unknown file as missing", async () => {
    const f = await fixture();
    const path = await f.file("brief.md");
    await f.store.updateContextFiles(f.id, async () => [path]);
    f.contextFiles.status.mockResolvedValueOnce({ ok: false, code: "storage" });
    await f.open();
    expect((await screen.findByRole("alert")).textContent).toBe(S.contextFiles.loadError);
    expect(screen.getByText(path)).toBeTruthy();
    expect(screen.queryByText(S.contextFiles.notFound)).toBeNull();
    expect(screen.queryByText(S.contextFiles.empty)).toBeNull();
  });

  it("shows the 100-file limit error and preserves the pinned list", async () => {
    const f = await fixture();
    const paths = Array.from({ length: MAX_CONTEXT_FILES }, (_, i) => join(f.root, `file-${i}`));
    await f.store.updateContextFiles(f.id, async () => paths);
    const extra = await f.file("extra");
    await f.open();
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [extra] });
    await userEvent.setup().click(screen.getByRole("button", { name: S.contextFiles.add }));
    await act(async () => {
      await f.bridge.addContextFiles.mock.results[0].value;
    });
    expect(list().getByRole("alert").textContent).toBe(S.contextFiles.limitError);
    expect(list().getAllByRole("listitem")).toHaveLength(MAX_CONTEXT_FILES);
    expect(screen.queryByText(extra)).toBeNull();
    expect((await f.store.list())[0].contextFiles).toEqual(paths);
  });

  it("opens a profile with hand-edited bad context metadata", async () => {
    const f = await fixture();
    const file = join(f.root, scope === "agent" ? "agents" : "projects", f.id, `${scope}.json`);
    const raw = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(
      file,
      scope === "agent" ? "{bad json" : JSON.stringify({ ...raw, contextFiles: "bad" }),
    );
    await f.open();
    expect(
      screen.getByRole("heading", { level: 1, name: scope === "agent" ? "Ada" : "Plan" }),
    ).toBeTruthy();
    expect(list().getByText(S.contextFiles.empty)).toBeTruthy();
  });
});
