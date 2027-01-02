// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { S } from "../src/strings.js";
import { MAX_TRANSFER_BYTES } from "../src/agents/transfer-types.js";
import { transferFile } from "./agent-transfer-fixtures.js";
import { savedAgent, deferred, identity } from "./agent-fixtures.js";
import { installFakeBridge, navLink } from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  location.hash = "";
  localStorage.clear();
});
const text = S.transfer;
const main = () => within(screen.getByRole("main"));
const dialog = () => within(screen.getByRole("dialog"));
async function show(initial = [savedAgent()]) {
  const f = await installFakeBridge(initial);
  location.hash = "#/agents";
  render(createElement(App));
  await waitFor(() => expect(f.list).toHaveBeenCalled());
  if (initial.length)
    await screen.findByRole("heading", { level: 3, name: initial[0].identity.name });
  return { ...f, user: userEvent.setup() };
}
async function pick(
  f: Awaited<ReturnType<typeof show>>,
  content = JSON.stringify(transferFile().file),
) {
  const path = join(f.root, "transfer-input.json");
  await fs.writeFile(path, content);
  f.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path] });
  await f.user.click(screen.getByRole("button", { name: text.importButton }));
  await screen.findByRole("dialog");
}
function dropFile(content: string, size?: number) {
  const file = new File([content], "agents.loom-agents.json", { type: "application/json" });
  const read = vi.fn(async () => content);
  Object.defineProperty(file, "text", { value: read });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  return { file, read, dataTransfer: { types: ["Files"], files: [file], dropEffect: "none" } };
}

it("previews names, backends, models, counts and default Rename conflicts before writing", async () => {
  const f = await show();
  await pick(f);
  expect(dialog().getByRole("heading", { name: text.previewTitle })).toBeTruthy();
  expect(dialog().getByRole("heading", { name: "Ada" })).toBeTruthy();
  expect(dialog().getByRole("heading", { name: "Grace" })).toBeTruthy();
  expect(
    dialog().getAllByText(`${S.backend.names.claude} · ${savedAgent().backend.model}`),
  ).toHaveLength(2);
  expect(dialog().getByText(text.counts(1, 2))).toBeTruthy();
  expect(dialog().getByText(text.counts(0, 1))).toBeTruthy();
  expect(
    (dialog().getByRole("combobox", { name: text.choice("Ada") }) as HTMLSelectElement).value,
  ).toBe("rename");
  expect((await f.store.list()).map((agent) => agent.identity.name)).toEqual(["Ada"]);
  expect(f.import).not.toHaveBeenCalled();
  await f.user.click(dialog().getByRole("button", { name: text.cancel }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: text.importButton }));
});

it("imports default renamed agents, refreshes badges and focuses the summary", async () => {
  const f = await show([
    savedAgent(),
    savedAgent({ id: "ada-2", identity: identity({ name: "Ada (2)", role: "", color: "blue" }) }),
  ]);
  await pick(f);
  await f.user.click(dialog().getByRole("button", { name: text.importConfirm }));
  const summary = await screen.findByText(text.importedSummary(2, 1, 2));
  await waitFor(() => expect(document.activeElement).toBe(summary.closest('[role="status"]')));
  expect(await screen.findByRole("heading", { level: 3, name: "Ada (3)" })).toBeTruthy();
  expect(screen.getAllByText(text.imported)).toHaveLength(2);
  expect((await f.scheduleStore.list())[0].enabled).toBe(false);
});

it("lists workflows affected by Skip, imports the rest and reports skipped agents", async () => {
  const f = await show();
  await pick(f);
  await f.user.selectOptions(dialog().getByRole("combobox", { name: text.choice("Ada") }), "skip");
  expect(dialog().getByText(text.skippedWorkflowsTitle)).toBeTruthy();
  expect(dialog().getByText("Review workflow")).toBeTruthy();
  expect(dialog().getByText("Together")).toBeTruthy();
  await f.user.click(dialog().getByRole("button", { name: text.importConfirm }));
  const summary = await screen.findByText(
    text.importedSummary(1, 0, 0) + " " + text.skippedAgents(1),
  );
  await waitFor(() => expect(document.activeElement).toBe(summary.closest('[role="status"]')));
  expect(await f.scheduleStore.list()).toEqual([]);
});

it("offers Replace, shows its preservation hint and saves that choice", async () => {
  const f = await show();
  await pick(f);
  await f.user.selectOptions(
    dialog().getByRole("combobox", { name: text.choice("Ada") }),
    "replace",
  );
  expect(dialog().getByText(text.replaceHint)).toBeTruthy();
  await f.user.click(dialog().getByRole("button", { name: text.importConfirm }));
  await screen.findByText(text.importedSummary(2, 1, 2));
  expect(f.import).toHaveBeenCalledWith(expect.any(String), { a1: "replace" });
  expect((await f.store.get("ada"))?.imported).toBe(true);
});

it("shows parse errors as a list and disables import", async () => {
  const f = await show();
  await pick(f, '{"format":"bad","version":99}');
  const errors = within(dialog().getByRole("alert"));
  expect(errors.getByText(text.badFormat).tagName).toBe("LI");
  expect(errors.getByText(text.badVersion)).toBeTruthy();
  expect(
    (dialog().getByRole("button", { name: text.importConfirm }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(f.import).not.toHaveBeenCalled();
});

it("accepts a file anywhere on Agents, displays and clears the drag outline, and reads File.text once", async () => {
  const f = await show();
  const file = dropFile(JSON.stringify(transferFile().file));
  fireEvent.dragEnter(document.body, { dataTransfer: file.dataTransfer });
  expect(main().getByText(text.dropHint).closest(".outline-dashed")).toBeTruthy();
  fireEvent.dragEnter(screen.getByRole("complementary"), { dataTransfer: file.dataTransfer });
  fireEvent.dragLeave(screen.getByRole("complementary"), { dataTransfer: file.dataTransfer });
  expect(main().getByText(text.dropHint)).toBeTruthy();
  expect(fireEvent.dragOver(document.body, { dataTransfer: file.dataTransfer })).toBe(false);
  fireEvent.drop(document.body, { dataTransfer: file.dataTransfer });
  await screen.findByRole("dialog");
  expect(screen.queryByText(text.dropHint)).toBeNull();
  expect(file.read).toHaveBeenCalledOnce();
  expect(f.previewImport).toHaveBeenCalledWith(JSON.stringify(transferFile().file));
  expect(f.import).not.toHaveBeenCalled();
});

it("ignores non-file drags and removes file listeners when leaving Agents", async () => {
  const f = await show();
  const nonFile = { types: ["text/plain"], files: [] };
  expect(fireEvent.dragEnter(document.body, { dataTransfer: nonFile })).toBe(true);
  expect(fireEvent.dragOver(document.body, { dataTransfer: nonFile })).toBe(true);
  expect(fireEvent.drop(document.body, { dataTransfer: nonFile })).toBe(true);
  expect(screen.queryByText(text.dropHint)).toBeNull();
  expect(f.previewImport).not.toHaveBeenCalled();
  await f.user.click(screen.getByRole("link", { name: S.profile.open }));
  const file = dropFile(JSON.stringify(transferFile().file));
  expect(fireEvent.drop(document.body, { dataTransfer: file.dataTransfer })).toBe(true);
  expect(file.read).not.toHaveBeenCalled();
});

it("removes the outline after the last file drag leaves", async () => {
  await show();
  const file = dropFile("{}");
  fireEvent.dragEnter(document.body, { dataTransfer: file.dataTransfer });
  expect(screen.getByText(text.dropHint)).toBeTruthy();
  fireEvent.dragLeave(document.body, { dataTransfer: file.dataTransfer });
  expect(screen.queryByText(text.dropHint)).toBeNull();
});

it("rejects an oversized drop before reading it or sending text to main", async () => {
  const f = await show();
  const file = dropFile("{}", MAX_TRANSFER_BYTES + 1);
  fireEvent.drop(document.body, { dataTransfer: file.dataTransfer });
  expect(await screen.findByText(text.tooLarge)).toBeTruthy();
  expect(file.read).not.toHaveBeenCalled();
  expect(f.previewImport).not.toHaveBeenCalled();
  expect(f.import).not.toHaveBeenCalled();
});

it("shows drop read failures and picker cancellation without opening a preview", async () => {
  const f = await show();
  const file = dropFile("{}");
  file.read.mockRejectedValueOnce(new Error("No access"));
  fireEvent.drop(document.body, { dataTransfer: file.dataTransfer });
  await screen.findByText(text.fileError);
  expect(screen.queryByRole("dialog")).toBeNull();
  await f.user.click(screen.getByRole("button", { name: text.importButton }));
  await waitFor(() => expect(f.pickImport).toHaveBeenCalledOnce());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.import).not.toHaveBeenCalled();
});

it("disables duplicate import submissions and reports a partial failure with focused counts", async () => {
  const f = await show();
  await pick(f);
  const pending = deferred<Awaited<ReturnType<typeof f.import>>>();
  f.import.mockReturnValueOnce(pending.promise);
  await f.user.click(dialog().getByRole("button", { name: text.importConfirm }));
  expect(
    (dialog().getByRole("button", { name: text.importing }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect((dialog().getByRole("button", { name: text.cancel }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  await act(async () =>
    pending.resolve({
      ok: true,
      value: {
        agents: 1,
        schedules: 0,
        workflows: 0,
        savedAgentNames: ["Ada (2)"],
        skippedAgents: 0,
        skippedWorkflows: [],
        errors: [text.importError],
      },
    }),
  );
  const summary = await screen.findByText(text.importedSummary(1, 0, 0));
  await waitFor(() => expect(document.activeElement).toBe(summary.closest('[role="status"]')));
  expect(screen.getByText(text.importError)).toBeTruthy();
  expect(f.import).toHaveBeenCalledOnce();
  expect(within(summary.closest('[role="status"]')!).getByText("Ada (2)").tagName).toBe("LI");
  expect(screen.getByText(text.savedAgents)).toBeTruthy();
});

it("shows the imported banner in profile and editor and clears it and the badge after saving", async () => {
  const f = await show([]);
  await pick(f);
  await f.user.click(dialog().getByRole("button", { name: text.importConfirm }));
  await screen.findByText(text.importedSummary(2, 1, 2));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await screen.findByRole("heading", { level: 3, name: "Ada" });
  await f.user.click(screen.getByRole("heading", { level: 3, name: "Ada" }).closest("a")!);
  expect(await main().findByText(text.review)).toBeTruthy();
  expect(main().getByText(text.reviewHint)).toBeTruthy();
  await f.user.click(main().getByRole("link", { name: S.common.editAgent }));
  expect(await main().findByText(text.review)).toBeTruthy();
  await f.user.click(main().getByRole("button", { name: S.edit.save }));
  await main().findByRole("heading", { name: "Ada", level: 1 });
  expect(main().queryByText(text.review)).toBeNull();
  expect((await f.store.get("ada"))?.imported).toBeUndefined();
  await f.user.click(navLink(S.nav.agents));
  await screen.findByRole("heading", { level: 3, name: "Grace" });
  expect(main().getAllByText(text.imported)).toHaveLength(1);
});

it.each(["agent", "workspace"])(
  "exports the %s with a header warning and polite counts",
  async (kind) => {
    const f = await show();
    f.export.mockResolvedValueOnce({
      ok: true,
      value: { canceled: false, agents: 3, schedules: 2, workflows: 1, skippedWorkflows: 2 },
    });
    if (kind === "agent")
      await f.user.click(screen.getByRole("heading", { name: "Ada", level: 3 }).closest("a")!);
    else await f.user.click(screen.getByRole("link", { name: S.profile.open }));
    await f.user.click(
      await main().findByRole("button", {
        name: kind === "agent" ? text.exportAgent : text.exportAll,
      }),
    );
    expect(dialog().getByText(text.exportHint)).toBeTruthy();
    expect(f.export).not.toHaveBeenCalled();
    await f.user.click(dialog().getByRole("button", { name: text.exportConfirm }));
    const status = await screen.findByText(text.exported(3, 2, 1) + " " + text.skippedExport(2));
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(f.export).toHaveBeenCalledWith(kind === "agent" ? "ada" : null);
  },
);

it("handles export cancellation and errors without reporting success", async () => {
  const f = await show();
  await f.user.click(screen.getByRole("heading", { name: "Ada", level: 3 }).closest("a")!);
  await f.user.click(await main().findByRole("button", { name: text.exportAgent }));
  await f.user.click(dialog().getByRole("button", { name: text.exportConfirm }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    main()
      .getAllByRole("status", { name: "" })
      .every((status) => status.textContent === ""),
  ).toBe(true);
  f.export.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(main().getByRole("button", { name: text.exportAgent }));
  await f.user.click(dialog().getByRole("button", { name: text.exportConfirm }));
  expect(await screen.findByText(text.exportError)).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("offers Replace only for the first Bob and previews and saves both final names", async () => {
  const f = await show([
    savedAgent({ id: "bob", identity: identity({ name: "Bob", role: "", color: "blue" }) }),
  ]);
  const { file } = transferFile();
  file.agents.forEach((entry) => {
    entry.agent.identity.name = "Bob";
  });
  await pick(f, JSON.stringify(file));
  const selects = dialog().getAllByRole("combobox", {
    name: text.choice("Bob"),
  }) as HTMLSelectElement[];
  expect(selects.map((select) => select.value)).toEqual(["rename", "rename"]);
  expect(within(selects[0]).getByRole("option", { name: text.replace })).toBeTruthy();
  expect(within(selects[1]).queryByRole("option", { name: text.replace })).toBeNull();
  expect(dialog().getByText(text.finalName("Bob (2)"))).toBeTruthy();
  expect(dialog().getByText(text.finalName("Bob (3)"))).toBeTruthy();
  for (const select of selects) {
    const hint = document.getElementById(select.getAttribute("aria-describedby")!);
    expect(hint?.textContent).toBe(text.conflict("Bob"));
  }
  await f.user.selectOptions(selects[0], "replace");
  expect(dialog().getByText(text.replaceHint).getAttribute("role")).toBe("status");
  expect(dialog().getByText(text.replaceHint).getAttribute("aria-live")).toBe("polite");
  expect(dialog().getByText(text.finalName("Bob"))).toBeTruthy();
  expect(dialog().getByText(text.finalName("Bob (2)"))).toBeTruthy();
  expect(dialog().queryByText(text.finalName("Bob (3)"))).toBeNull();
  await f.user.click(dialog().getByRole("button", { name: text.importConfirm }));
  await screen.findByText(text.importedSummary(2, 1, 2));
  expect((await f.store.list()).map((agent) => agent.identity.name)).toEqual(["Bob", "Bob (2)"]);
});

it("lists each agent's pinned paths and places Import before the agent list", async () => {
  const f = await show();
  const { file } = transferFile();
  file.agents[0].contextFiles = ["/fake-project/ada.md", "/fake-project/instructions.txt"];
  file.agents[1].contextFiles = ["/fake-project/grace.md"];
  await pick(f, JSON.stringify(file));
  const button = dialog().getByRole("button", { name: text.importConfirm });
  for (const entry of file.agents) {
    const heading = dialog().getByRole("heading", { name: entry.agent.identity.name });
    expect(button.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const row = within(heading.closest("li")!);
    expect(row.getByText(text.pinnedPaths)).toBeTruthy();
    for (const path of entry.contextFiles) expect(row.getByText(path).tagName).toBe("LI");
  }
});

it("lists watch folders in the preview and imports their schedules turned off", async () => {
  const f = await show();
  const { file } = transferFile();
  const folder = "/other-machine/inbox";
  file.agents[0].schedules[0].trigger = { kind: "watch", folder, pattern: "*.pdf" };
  await pick(f, JSON.stringify(file));
  const row = within(dialog().getByRole("heading", { name: "Ada" }).closest("li")!);
  expect(row.getByText(S.schedules.watch.title)).toBeTruthy();
  expect(row.getByText(folder).tagName).toBe("LI");
  await f.user.click(dialog().getByRole("button", { name: text.importConfirm }));
  await screen.findByText(text.importedSummary(2, 1, 2));
  expect(await f.scheduleStore.list()).toMatchObject([
    { enabled: false, trigger: { kind: "watch", folder, pattern: "*.pdf" } },
  ]);
});

it("rejects multiple dropped files without reading or importing either", async () => {
  const f = await show();
  const first = dropFile(JSON.stringify(transferFile().file));
  const second = dropFile("{}");
  fireEvent.drop(document.body, {
    dataTransfer: { types: ["Files"], files: [first.file, second.file] },
  });
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", text.multipleFiles);
  expect(first.read).not.toHaveBeenCalled();
  expect(second.read).not.toHaveBeenCalled();
  expect(f.previewImport).not.toHaveBeenCalled();
  expect(f.import).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["agents", "schedules"])(
  "shows the %s limit as an alert list and disables import",
  async (kind) => {
    const f = await show();
    const { file } = transferFile();
    if (kind === "agents")
      file.agents = Array.from({ length: 101 }, (_, index) => ({
        ...file.agents[0],
        ref: `a${index + 1}`,
      }));
    else file.agents[0].schedules = Array.from({ length: 51 }, () => file.agents[0].schedules[0]);
    await pick(f, JSON.stringify(file));
    const alert = dialog().getByRole("alert");
    expect(alert.tagName).toBe("DIV");
    expect(within(alert).getByRole("list")).toBeTruthy();
    expect(
      within(alert).getByText(kind === "agents" ? text.tooManyAgents : text.tooManySchedules(1)),
    ).toBeTruthy();
    expect(dialog().getByRole("button", { name: text.importConfirm })).toHaveProperty(
      "disabled",
      true,
    );
    expect(f.import).not.toHaveBeenCalled();
  },
);
