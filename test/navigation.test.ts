// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { installFakeBridge } from "./fake-bridge.js";

beforeEach(async () => { await installFakeBridge(); });
afterEach(() => {
  cleanup(); localStorage.clear(); history.replaceState(null, "", "#/");
  document.documentElement.removeAttribute("data-theme");
});

it("keeps exactly nine sidebar links in order and the library heading unchanged", () => {
  render(createElement(App));
  const sidebar = within(screen.getByRole("complementary"));
  const links = within(sidebar.getByRole("navigation")).getAllByRole("link");
  expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Agents", "#/agents"], ["Projects", "#/projects"], ["Teams", "#/teams"],
    ["Sessions", "#/sessions"], ["Review", "#/review"], ["Schedules", "#/schedules"], ["Workflows", "#/workflows"], ["Usage", "#/usage"], ["Files", "#/files"],
  ]);
  expect(sidebar.getByRole("link", { name: S.nav.settings }).getAttribute("href")).toBe("#/settings");
  expect(sidebar.getByRole("link", { name: S.profile.open }).getAttribute("href")).toBe("#/profile");
  for (const link of links) expect(link.getAttribute("title")).toBe(link.textContent);
  expect(sidebar.queryByRole("radiogroup", { name: S.theme.label })).toBeNull();
  expect(screen.getByRole("heading", { name: S.nav.agentLibrary })).toBeTruthy();
});

it("opens Settings from the rail and marks its link current", async () => {
  const user = userEvent.setup(); render(createElement(App));
  const settings = within(screen.getByRole("complementary")).getByRole("link", { name: S.nav.settings });
  expect(settings.getAttribute("title")).toBe(S.nav.settings);
  expect(settings.getAttribute("aria-current")).toBeNull();
  await user.click(settings);
  expect(location.hash).toBe("#/settings");
  expect(await screen.findByRole("heading", { name: S.settings.title })).toBeTruthy();
  expect(settings.getAttribute("aria-current")).toBe("page");
  await user.click(screen.getByRole("link", { name: S.profile.open }));
  expect(settings.getAttribute("aria-current")).toBeNull();
});

it.each([
  ["#/settings/general", "page"], ["#/settings-other", null],
])("marks Settings current only for its route prefix: %s", (route, current) => {
  history.replaceState(null, "", route); render(createElement(App));
  expect(within(screen.getByRole("complementary")).getByRole("link", { name: S.nav.settings })
    .getAttribute("aria-current")).toBe(current);
  expect(screen.getByRole("main").textContent).toBe("");
});

it("opens the profile page and its Theme card from the rail avatar", async () => {
  const user = userEvent.setup(); render(createElement(App));
  const profile = within(screen.getByRole("complementary")).getByRole("link", { name: S.profile.open });
  expect(profile.getAttribute("title")).toBe(S.profile.open);
  expect(profile.getAttribute("aria-current")).toBeNull();
  expect(profile.querySelector("svg")).toBeTruthy();
  await user.click(profile);
  expect(location.hash).toBe("#/profile");
  const main = within(screen.getByRole("main"));
  expect(await main.findByRole("heading", { name: S.profile.open, level: 1 })).toBeTruthy();
  expect(main.getByRole("heading", { name: S.profile.identity })).toBeTruthy();
  const heading = main.getByRole("heading", { name: S.theme.label, level: 2 });
  const card = within(heading.closest('[data-slot="card"]')! as HTMLElement);
  const toggle = within(card.getByRole("radiogroup", { name: S.theme.label }));
  expect(toggle.getAllByRole("radio").map((item) => item.textContent)).toEqual([
    S.theme.auto, S.theme.light, S.theme.dark,
  ]);
  expect(profile.getAttribute("aria-current")).toBe("page");
  await user.click(screen.getByRole("link", { name: S.nav.agents }));
  expect(profile.getAttribute("aria-current")).toBeNull();
  expect(main.queryByRole("radiogroup", { name: S.theme.label })).toBeNull();
});
