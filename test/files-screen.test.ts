// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { S } from "../src/strings.js";
import type { TemplateInput } from "../src/templates/template.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { button, installFakeBridge, select, textbox } from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});
const input = { name: "Research brief", text: "First line\nSecond line\nThird line" };
async function fixture(initial: TemplateInput[] = []) {
  const bridge = await installFakeBridge([savedAgent()]);
  for (const template of initial) await bridge.templateStore.save(template);
  const user = userEvent.setup();
  const open = async () => {
    render(createElement(App));
    await user.click(screen.getByRole("link", { name: S.nav.files }));
    await waitFor(() => expect(bridge.templates.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(button(S.templates.addTitle).disabled).toBe(false));
  };
  return { bridge, user, open };
}
function card(name: string) {
  return within(screen.getByRole("region", { name }));
}

it("opens Files with its title, hint and empty state", async () => {
  const f = await fixture();
  await f.open();
  expect(location.hash).toBe("#/files");
  expect(screen.getByRole("heading", { name: S.templates.title, level: 1 })).toBeTruthy();
  expect(screen.getByText(S.templates.hint)).toBeTruthy();
  expect(await screen.findByText(S.templates.emptyAdd)).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(f.bridge.templates.list).toHaveBeenCalledTimes(2);
});

it("lists cards with names, previews, and edit toggles that open prefilled forms", async () => {
  const f = await fixture([input]);
  await f.open();
  const row = card(input.name);
  expect(row.getByText(/First line Second line Third line/)).toBeTruthy();
  expect(row.getByRole("button", { name: S.common.remove })).toBeTruthy();
  const edit = row.getByRole("button", { name: S.common.edit });
  expect(edit.getAttribute("aria-expanded")).toBe("false");
  await f.user.click(edit);
  expect(edit.getAttribute("aria-expanded")).toBe("true");
  expect(textbox(S.templates.name).value).toBe(input.name);
  expect(textbox(S.templates.content).value).toBe(input.text);
  await f.user.click(edit);
  expect(edit.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("adds a template and shares it with the launcher", async () => {
  const f = await fixture();
  await f.open();
  await f.user.click(button(S.templates.addTitle));
  await f.user.type(textbox(S.templates.name), "  Research brief  ");
  await f.user.type(textbox(S.templates.content), input.text);
  await f.user.click(button(S.templates.add));
  await screen.findByRole("heading", { name: input.name, level: 3 });
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(f.bridge.templates.save).toHaveBeenCalledExactlyOnceWith(input, undefined);
  await f.user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await f.user.click(screen.getAllByRole("link", { name: S.sessions.newSession })[0]);
  await screen.findByRole("combobox", { name: S.templates.pick });
  await f.user.selectOptions(select(S.templates.pick), "research-brief.md");
  expect(textbox(S.sessions.message).value).toBe(input.text);
  expect(f.bridge.templates.list).toHaveBeenCalledTimes(3);
});

it("saves an edit including a new filename and replaces the old card", async () => {
  const f = await fixture([input]);
  await f.open();
  await f.user.click(card(input.name).getByRole("button", { name: S.common.edit }));
  await f.user.clear(textbox(S.templates.name));
  await f.user.type(textbox(S.templates.name), "Renamed");
  await f.user.clear(textbox(S.templates.content));
  await f.user.type(textbox(S.templates.content), "Updated text");
  await f.user.click(button(S.templates.save));
  await screen.findByRole("heading", { name: "Renamed", level: 3 });
  expect(screen.queryByRole("heading", { name: input.name })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(f.bridge.templates.save).toHaveBeenCalledExactlyOnceWith(
    { name: "Renamed", text: "Updated text" },
    "research-brief.md",
  );
  expect(await f.bridge.templateStore.list()).toMatchObject([
    { id: "renamed.md", name: "Renamed", text: "Updated text" },
  ]);
});

it("keeps only one form open and Cancel discards both new and edited drafts", async () => {
  const f = await fixture([input, { name: "Second", text: "Second text" }]);
  await f.open();
  await f.user.click(card(input.name).getByRole("button", { name: S.common.edit }));
  await f.user.type(textbox(S.templates.content), " edits");
  await f.user.click(card("Second").getByRole("button", { name: S.common.edit }));
  expect(screen.getAllByRole("textbox")).toHaveLength(2);
  expect(textbox(S.templates.name).value).toBe("Second");
  expect(
    card(input.name).getByRole("button", { name: S.common.edit }).getAttribute("aria-expanded"),
  ).toBe("false");
  await f.user.click(button(S.templates.addTitle));
  expect(screen.getAllByRole("textbox")).toHaveLength(2);
  expect(textbox(S.templates.name).value).toBe("");
  await f.user.type(textbox(S.templates.name), "Unsaved");
  await f.user.click(button(S.builder.cancel));
  expect(screen.queryByRole("textbox")).toBeNull();
  await f.user.click(card(input.name).getByRole("button", { name: S.common.edit }));
  expect(textbox(S.templates.content).value).toBe(input.text);
  await f.user.type(textbox(S.templates.content), " edit");
  await f.user.click(button(S.builder.cancel));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(f.bridge.templates.save).not.toHaveBeenCalled();
});

it("shows accessible inline errors for blank name and text without saving", async () => {
  const f = await fixture();
  await f.open();
  await f.user.click(button(S.templates.addTitle));
  await f.user.type(textbox(S.templates.name), " ");
  await f.user.type(textbox(S.templates.content), "\n ");
  await f.user.click(button(S.templates.add));
  expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
    S.templates.nameRequired,
    S.templates.textRequired,
  ]);
  expect(textbox(S.templates.name).getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(textbox(S.templates.name));
  await f.user.type(textbox(S.templates.name), "Name");
  await f.user.click(button(S.templates.add));
  expect(screen.getByRole("alert").textContent).toBe(S.templates.textRequired);
  expect(document.activeElement).toBe(textbox(S.templates.content));
  expect(f.bridge.templates.save).not.toHaveBeenCalled();
});

it("collapses tabs and spaces in a template name before saving", async () => {
  const f = await fixture();
  await f.open();
  await f.user.click(button(S.templates.addTitle));
  fireEvent.change(textbox(S.templates.name), { target: { value: "  Research\t\t  brief  " } });
  await f.user.type(textbox(S.templates.content), input.text);
  await f.user.click(button(S.templates.add));
  await screen.findByRole("region", { name: input.name });
  expect(f.bridge.templates.save).toHaveBeenCalledExactlyOnceWith(input, undefined);
});

it.each(["\0", "\u007f", "\u0085"])(
  "shows a name error for a remaining control character: %j",
  async (character) => {
    const f = await fixture();
    await f.open();
    await f.user.click(button(S.templates.addTitle));
    fireEvent.change(textbox(S.templates.name), { target: { value: `Research${character}brief` } });
    await f.user.type(textbox(S.templates.content), input.text);
    await f.user.click(button(S.templates.add));
    expect(screen.getByRole("alert").textContent).toBe(S.templates.nameInvalid);
    expect(textbox(S.templates.name).getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(textbox(S.templates.name));
    expect(f.bridge.templates.save).not.toHaveBeenCalled();
  },
);

it("reloads hand-dropped and removed files on each visit to Files", async () => {
  const f = await fixture([input]);
  await f.open();
  expect(screen.getByRole("region", { name: input.name })).toBeTruthy();
  await f.user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await fs.rm(join(f.bridge.root, "templates", "research-brief.md"));
  await fs.writeFile(join(f.bridge.root, "templates", "My Notes.md"), "New notes");
  await f.user.click(screen.getByRole("link", { name: S.nav.files }));
  expect(await screen.findByRole("region", { name: "My Notes" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: input.name })).toBeNull();
  expect(f.bridge.templates.list).toHaveBeenCalledTimes(3);
});

it("ignores an earlier template load that finishes after a route reload", async () => {
  const f = await fixture([input]);
  const pending = deferred<Awaited<ReturnType<typeof f.bridge.templates.list>>>();
  f.bridge.templates.list.mockReturnValueOnce(pending.promise);
  await f.open();
  expect(screen.getByRole("region", { name: input.name })).toBeTruthy();
  await act(async () => pending.resolve({ ok: true, value: [] }));
  expect(screen.getByRole("region", { name: input.name })).toBeTruthy();
});

it("guards duplicate submits, retains failed drafts, and permits a retry", async () => {
  const f = await fixture();
  await f.open();
  await f.user.click(button(S.templates.addTitle));
  await f.user.type(textbox(S.templates.name), input.name);
  await f.user.type(textbox(S.templates.content), input.text);
  const pending = deferred<Awaited<ReturnType<typeof f.bridge.templates.save>>>();
  f.bridge.templates.save.mockReturnValueOnce(pending.promise);
  const form = button(S.templates.add).closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(f.bridge.templates.save).toHaveBeenCalledOnce();
  expect(button(S.templates.addTitle).disabled).toBe(true);
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(screen.getByRole("alert").textContent).toBe(S.templates.saveError);
  expect(textbox(S.templates.content).value).toBe(input.text);
  await f.user.click(button(S.templates.add));
  await screen.findByRole("heading", { name: input.name, level: 3 });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("confirms removal with the name, supports Cancel, and shows a safe delete error before retry", async () => {
  const f = await fixture([input]);
  await f.open();
  await f.user.click(card(input.name).getByRole("button", { name: S.common.remove }));
  let dialog = within(screen.getByRole("dialog", { name: S.templates.deleteTitle }));
  expect(dialog.getByText(input.name)).toBeTruthy();
  expect(dialog.getByText(S.templates.deleteDescription)).toBeTruthy();
  expect(f.bridge.templates.delete).not.toHaveBeenCalled();
  await f.user.click(dialog.getByRole("button", { name: S.builder.cancel }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await f.user.click(card(input.name).getByRole("button", { name: S.common.remove }));
  dialog = within(screen.getByRole("dialog", { name: S.templates.deleteTitle }));
  f.bridge.templates.delete.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(dialog.getByRole("button", { name: S.common.remove }));
  expect((await dialog.findByRole("alert")).textContent).toBe(S.templates.deleteError);
  await f.user.click(dialog.getByRole("button", { name: S.common.remove }));
  await screen.findByText(S.templates.emptyAdd);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await f.bridge.templateStore.list()).toEqual([]);
});

it("shows a load error and retries to recover the list", async () => {
  const f = await fixture([input]);
  f.bridge.templates.list.mockResolvedValue({ ok: false, code: "storage" });
  await f.open();
  expect(screen.getByRole("alert").textContent).toBe(S.templates.loadError);
  expect(screen.queryByText(S.templates.emptyAdd)).toBeNull();
  f.bridge.templates.list.mockResolvedValue({
    ok: true,
    value: await f.bridge.templateStore.list(),
  });
  await f.user.click(button(S.common.retry));
  await screen.findByRole("heading", { name: input.name, level: 3 });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(f.bridge.templates.list).toHaveBeenCalledTimes(3);
});
