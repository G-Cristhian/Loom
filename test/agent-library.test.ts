// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { COVER_TOPICS, coverLabel } from "../src/agents/agent-covers.js";
import { AGENTS_VIEW_KEY } from "../ui/src/lib/storage-keys";
import { identity, savedAgent } from "./agent-fixtures.js";
import { button, installFakeBridge, select, textbox } from "./fake-bridge.js";

const text = S.library;
let bridge: Awaited<ReturnType<typeof installFakeBridge>>;
beforeEach(async () => {
  bridge = await installFakeBridge([
    savedAgent({
      identity: identity({
        name: "Ada",
        role: "Researcher",
        description: "Finds sources.",
        icon: "telescope",
      }),
    }),
    savedAgent({
      identity: identity({ name: "Grace", role: "Developer", color: "green", icon: "code" }),
      backend: { id: "gpt", model: "gpt-4.1" },
    }),
    savedAgent({
      identity: identity({ name: "Lin", role: "Researcher", color: "violet", cover: "tall-ship" }),
    }),
  ]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

const cards = () =>
  screen.queryAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
async function openLibrary() {
  history.replaceState(null, "", "#/agents");
  const user = userEvent.setup();
  const view = render(createElement(App));
  await screen.findByRole("heading", { name: "Ada", level: 3 });
  return { user, ...view };
}
async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(button(text.actions(name)));
  return within(await screen.findByRole("menu"));
}

it("shows each agent's cover, icon and description", async () => {
  await openLibrary();
  const card = (name: string) => screen.getByRole("heading", { name, level: 3 }).closest("a")!;
  expect(within(card("Ada")).getByText("Finds sources.")).toBeTruthy();
  expect(card("Ada").querySelector(".agent-icon svg")?.classList.contains("lucide-telescope")).toBe(
    true,
  );
  expect(card("Grace").querySelector("img")?.getAttribute("src")).toContain("forest-viaduct");
  expect(card("Lin").querySelector("img")?.getAttribute("src")).toContain("tall-ship");
});

it("searches names, roles, descriptions and models, and filters by role", async () => {
  const { user } = await openLibrary();
  const search = screen.getByRole("searchbox", { name: text.search });
  for (const [query, expected] of [
    ["ada", ["Ada"]],
    ["SOURCES", ["Ada"]],
    ["developer", ["Grace"]],
    ["gpt-4.1", ["Grace"]],
    ["lin research", ["Lin"]],
  ] as const) {
    await user.clear(search);
    await user.type(search, query);
    expect(cards()).toEqual(expected);
  }
  await user.clear(search);
  expect([...select(text.roleFilter).options].map((option) => option.textContent)).toEqual([
    text.allRoles,
    "Developer",
    "Researcher",
  ]);
  await user.selectOptions(select(text.roleFilter), "Researcher");
  expect(cards()).toEqual(["Ada", "Lin"]);
  await user.type(search, "grace");
  expect(screen.getByText(text.noMatches)).toBeTruthy();
  await user.click(button(text.clearFilters));
  expect(cards()).toEqual(["Ada", "Grace", "Lin"]);
});

it("switches between grid and list and remembers the choice", async () => {
  const { user, unmount } = await openLibrary();
  const list = () => document.querySelector(".agent-cards")?.getAttribute("data-view");
  expect(list()).toBe("grid");
  await user.click(screen.getByRole("radio", { name: text.list }));
  expect(list()).toBe("list");
  await user.click(screen.getByRole("radio", { name: text.list }));
  expect(list()).toBe("list");
  expect(localStorage.getItem(AGENTS_VIEW_KEY)).toBe("list");
  unmount();
  await openLibrary();
  expect(list()).toBe("list");
});

it("offers session, edit, export and delete for each card, without a session for API-only models", async () => {
  const { user } = await openLibrary();
  let menu = await openMenu(user, "Grace");
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    S.common.editAgent,
    S.transfer.exportAgent,
    S.common.deleteAgent,
  ]);
  await user.keyboard("{Escape}");
  menu = await openMenu(user, "Ada");
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    S.sessions.startSession,
    S.common.editAgent,
    S.transfer.exportAgent,
    S.common.deleteAgent,
  ]);
  expect(menu.getByRole("menuitem", { name: S.common.editAgent }).getAttribute("href")).toBe(
    "#/agents/ada/edit",
  );
  await user.click(menu.getByRole("menuitem", { name: S.transfer.exportAgent }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  await user.keyboard("{Escape}");
  menu = await openMenu(user, "Ada");
  await user.click(menu.getByRole("menuitem", { name: S.common.deleteAgent }));
  const dialog = within(await screen.findByRole("dialog", { name: text.deleteTitle }));
  expect(bridge.delete).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: text.delete }));
  await vi.waitFor(() => expect(cards()).toEqual(["Grace", "Lin"]));
  expect(bridge.delete).toHaveBeenCalledExactlyOnceWith("ada");
});

it("lists the three latest sessions", async () => {
  for (let i = 0; i < 4; i++)
    await bridge.sessionStore.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      text: `Question ${i}`,
    });
  await openLibrary();
  const recent = within(screen.getByRole("region", { name: text.recentSessions }));
  expect(await recent.findAllByRole("listitem")).toHaveLength(3);
  expect(recent.getByRole("link", { name: text.viewAll }).getAttribute("href")).toBe("#/sessions");
});

it("saves the chosen description, icon and cover, and can go back to the color's cover", async () => {
  history.replaceState(null, "", "#/agents/ada/edit");
  const user = userEvent.setup();
  render(createElement(App));
  await screen.findByRole("heading", { name: S.common.editAgent, level: 1 });
  await user.clear(textbox(S.identity.description));
  await user.type(textbox(S.identity.description), "  Checks facts. ");
  await user.click(screen.getByRole("radio", { name: S.identity.icons.book }));
  await user.click(button(S.identity.changeCover));
  let dialog = within(await screen.findByRole("dialog", { name: S.identity.changeCover }));
  await user.selectOptions(dialog.getByRole("combobox", { name: S.identity.topic }), "coast");
  expect(dialog.getAllByRole("button", { pressed: false }).map((item) => item.textContent)).toEqual(
    COVER_TOPICS.coast.map(coverLabel),
  );
  await user.click(dialog.getByRole("button", { name: coverLabel("tall-ship") }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector(".agent-form-side .agent-cover")?.getAttribute("src")).toContain(
    "tall-ship",
  );
  await user.click(button(S.edit.save));
  await screen.findByRole("heading", { name: "Ada", level: 1 });
  expect((await bridge.store.get("ada"))?.identity).toEqual({
    name: "Ada",
    role: "Researcher",
    description: "Checks facts.",
    color: "blue",
    icon: "book",
    cover: "tall-ship",
  });
  await user.click(screen.getByRole("link", { name: S.common.editAgent }));
  await user.click(button(S.identity.changeCover));
  dialog = within(await screen.findByRole("dialog", { name: S.identity.changeCover }));
  await user.click(dialog.getByRole("button", { name: S.identity.autoCover }));
  await user.click(button(S.edit.save));
  await screen.findByRole("heading", { name: "Ada", level: 1 });
  expect((await bridge.store.get("ada"))?.identity.cover).toBe("");
});
