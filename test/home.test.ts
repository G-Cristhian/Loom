// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { savedAgent } from "./agent-fixtures.js";
import { NEW_AGENT_ROUTE } from "../ui/src/lib/hash-router";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { installFakeBridge } from "./fake-bridge.js";

beforeEach(async () => { await installFakeBridge(); });

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  document.documentElement.removeAttribute("data-theme");
});

it("shows both home sections with creation links and opens New Agent", async () => {
  const user = userEvent.setup();
  render(createElement(App));
  const nav = within(screen.getByRole("navigation"));
  expect(nav.getByRole("link", { name: S.nav.agents }).getAttribute("href")).toBe("#/agents");
  expect(nav.getByRole("link", { name: S.nav.projects }).getAttribute("href")).toBe("#/projects");

  const agents = within(screen.getByRole("region", { name: S.nav.agentLibrary }));
  const projects = within(screen.getByRole("region", { name: S.nav.projects }));
  expect(agents.getByRole("heading", { name: S.nav.agentLibrary })).toBeTruthy();
  expect(projects.getByRole("heading", { name: S.nav.projects })).toBeTruthy();
  expect(agents.getByText(S.home.noAgents)).toBeTruthy();
  expect(projects.getByText(S.home.noProjects)).toBeTruthy();

  expect(projects.getByRole("link", { name: S.home.newProject }).getAttribute("href")).toBe("#/new-project");
  await user.click(agents.getByRole("link", { name: S.home.newAgent }));
  expect(screen.getByRole("heading", { name: S.builder.templatePicker.title })).toBeTruthy();
  expect(location.hash).toBe(NEW_AGENT_ROUTE);
});

it("opens the builder from its hash and follows links from a clean draft without confirmation", async () => {
  history.replaceState(null, "", NEW_AGENT_ROUTE);
  const user = userEvent.setup();
  render(createElement(App));
  await user.click(screen.getByRole("button", { name: S.builder.templatePicker.blank }));
  expect(screen.getByRole("heading", { name: S.builder.title })).toBeTruthy();
  await user.click(screen.getByRole("link", { name: S.nav.projects }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("heading", { name: S.builder.title })).toBeNull();
  expect(screen.getByText(S.home.noProjects)).toBeTruthy();
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
  await user.click(screen.getByRole("link", { name: S.nav.agents }));
  expect(screen.getByText(S.home.noAgents)).toBeTruthy();
  expect(screen.queryByText(S.home.noProjects)).toBeNull();
});

it("renders home and builder wording, labels, placeholders, and errors from strings.ts", async () => {
  const wording = new Set<string>();
  function collect(value: unknown) {
    if (typeof value === "string") wording.add(value);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  }
  collect(S);
  function checkWording() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let text;
    while ((text = walker.nextNode())) {
      // User-editable values are content, including the generated Markdown config.
      if (text.parentElement?.tagName === "TEXTAREA") continue;
      const value = text.textContent?.trim();
      if (value) expect(wording.has(value), value).toBe(true);
    }
    for (const element of document.body.querySelectorAll("[aria-label], [title], [alt], [placeholder]")) {
      for (const attribute of ["aria-label", "title", "alt", "placeholder"]) {
        const value = element.getAttribute(attribute);
        if (value) expect(wording.has(value), value).toBe(true);
      }
    }
  }
  const user = userEvent.setup();
  render(createElement(App));
  checkWording();
  await user.click(screen.getByRole("link", { name: S.home.newAgent }));
  await user.click(screen.getByRole("button", { name: S.builder.templatePicker.blank }));
  await user.click(screen.getByRole("button", { name: S.builder.save }));
  checkWording();
  const nav = within(screen.getByRole("tablist", { name: S.builder.navigation }));
  for (const label of Object.values(S.builder.sections)) {
    await user.click(nav.getByRole("tab", { name: label }));
    checkWording();
  }
  await user.click(nav.getByRole("tab", { name: S.builder.sections.harness }));
  await user.click(screen.getByRole("button", { name: S.harness.templates.coding }));
  await user.click(screen.getByRole("button", { name: S.harness.templates.study }));
  checkWording();
});

it("loads saved agents from the bridge on startup", async () => {
  const bridge = await installFakeBridge([savedAgent()]);
  render(createElement(App));
  await screen.findByRole("heading", { name: "Ada" });
  expect(bridge.list).toHaveBeenCalledOnce();
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows an empty library and a short message when the first load fails", async () => {
  const bridge = await installFakeBridge();
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(App));
  expect((await screen.findByRole("alert")).textContent).toBe(S.library.loadError);
  expect(screen.getByText(S.home.noAgents)).toBeTruthy();
  expect(bridge.save).not.toHaveBeenCalled();
});
