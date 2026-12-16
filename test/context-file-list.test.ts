// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextFileList } from "../ui/src/context-file-list";
import { MAX_CONTEXT_BYTES } from "../src/context-files.js";
import { S } from "../src/strings.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
describe.each(["agent", "project"] as const)("%s context list", (scope) => {
  async function fixture() {
    const f = await installFakeBridge([savedAgent()], [{ type: "other", name: "Plan" }]);
    const id = scope === "agent" ? "ada" : "plan";
    const bridge = scope === "agent" ? f : f.projects;
    const store = scope === "agent" ? f.store : f.projectStore;
    const open = () => render(createElement(ContextFileList, { scope, id }));
    const file = async (name: string, content = "Text") => { const path = join(f.root, name); await fs.writeFile(path, content); return path; };
    return { ...f, id, bridge, store, open, file };
  }

  it("shows the empty hint and small outline add button", async () => {
    const f = await fixture(); f.open();
    expect(await screen.findByText(S.contextFiles.empty)).toBeTruthy();
    const add = screen.getByRole("button", { name: S.contextFiles.add });
    expect(add.getAttribute("data-variant")).toBe("outline");
    expect(add.getAttribute("data-size")).toBe("sm");
    expect(f.contextFiles.status).toHaveBeenCalledExactlyOnceWith([]);
  });

  it("shows paths with tooltips and ellipsis, missing badges, and large badges only above 500 KB", async () => {
    const f = await fixture();
    const missing = await f.file("missing.md");
    const large = await f.file("large.md", "x".repeat(MAX_CONTEXT_BYTES + 1));
    const boundary = await f.file("boundary.md", "x".repeat(MAX_CONTEXT_BYTES));
    await f.store.addContextFiles(f.id, [missing, large, boundary]); await fs.unlink(missing);
    f.open();
    expect(await screen.findByText(S.contextFiles.notFound)).toBeTruthy();
    expect(screen.getByText(S.contextFiles.large)).toBeTruthy();
    const rows = screen.getAllByRole("listitem");
    for (const [i, path] of [missing, large, boundary].entries()) {
      const label = within(rows[i]).getByText(path);
      expect(label.getAttribute("title")).toBe(path);
      expect(label.classList.contains("truncate")).toBe(true);
      expect(label.classList.contains("mono")).toBe(true);
      const remove = within(rows[i]).getByRole("button", { name: S.contextFiles.remove });
      expect(remove.getAttribute("data-variant")).toBe("ghost"); expect(remove.querySelector("svg")).toBeTruthy();
    }
    expect(within(rows[0]).getByText(S.contextFiles.notFound).getAttribute("data-slot")).toBe("badge");
    expect(within(rows[1]).getByText(S.contextFiles.large).getAttribute("data-slot")).toBe("badge");
    expect(within(rows[2]).queryByText(S.contextFiles.large)).toBeNull();
    expect(f.contextFiles.status).toHaveBeenCalledExactlyOnceWith([missing, large, boundary]);
  });

  it("adds picker selections, removes exact paths and refreshes status after each action and remount", async () => {
    const f = await fixture(); const path = await f.file("brief.md");
    f.open(); await screen.findByText(S.contextFiles.empty);
    const user = userEvent.setup();
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] });
    await user.click(screen.getByRole("button", { name: S.contextFiles.add }));
    expect(await screen.findByText(path)).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("button", { name: S.contextFiles.remove }) as HTMLButtonElement).disabled).toBe(false));
    expect(f.bridge.addContextFiles).toHaveBeenCalledExactlyOnceWith(f.id);
    expect(f.contextFiles.status).toHaveBeenLastCalledWith([path]);
    await user.click(screen.getByRole("button", { name: S.contextFiles.remove }));
    expect(await screen.findByText(S.contextFiles.empty)).toBeTruthy();
    expect(f.bridge.removeContextFile).toHaveBeenCalledExactlyOnceWith(f.id, path);
    expect(f.contextFiles.status).toHaveBeenCalledTimes(3);
    cleanup(); f.open(); await screen.findByText(S.contextFiles.empty);
    expect(f.contextFiles.status).toHaveBeenCalledTimes(4);
  });

  it.each(["add", "remove"] as const)("guards repeated %s clicks and shows a safe error with a working retry", async (action) => {
    const f = await fixture(); const path = await f.file("brief.md");
    if (action === "remove") await f.store.addContextFiles(f.id, [path]);
    f.open();
    await waitFor(() => expect((screen.getByRole("button", { name: S.contextFiles.add }) as HTMLButtonElement).disabled).toBe(false));
    const pending = deferred<{ ok: false; code: "storage" }>();
    const method = action === "add" ? f.bridge.addContextFiles : f.bridge.removeContextFile;
    method.mockReturnValueOnce(pending.promise);
    const button = screen.getByRole("button", { name: S.contextFiles[action] }) as HTMLButtonElement;
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(method).toHaveBeenCalledOnce(); expect(button.disabled).toBe(true);
    await act(async () => pending.resolve({ ok: false, code: "storage" }));
    expect((await screen.findByRole("alert")).textContent).toBe(action === "add" ? S.contextFiles.addError : S.contextFiles.removeError);
    expect(button.disabled).toBe(false);
    if (action === "add") f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] });
    await userEvent.setup().click(button);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(await screen.findByText(action === "add" ? path : S.contextFiles.empty)).toBeTruthy();
    expect(method).toHaveBeenCalledTimes(2);
  });

  it("reports a failed status refresh without presenting an unknown file as missing", async () => {
    const f = await fixture(); const path = await f.file("brief.md");
    await f.store.addContextFiles(f.id, [path]);
    f.contextFiles.status.mockResolvedValueOnce({ ok: false, code: "storage" });
    f.open();
    expect((await screen.findByRole("alert")).textContent).toBe(S.contextFiles.loadError);
    expect(screen.getByText(path)).toBeTruthy();
    expect(screen.queryByText(S.contextFiles.notFound)).toBeNull();
    expect(screen.queryByText(S.contextFiles.empty)).toBeNull();
  });
});
