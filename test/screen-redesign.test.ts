// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { FilesScreen } from "../ui/src/files-screen";
import { SectionNav } from "../ui/src/screen-layout";
import { screenCopy } from "../ui/src/screen-copy";
import { S } from "../src/strings";
import { installFakeBridge } from "./fake-bridge";
import { savedAgent } from "./agent-fixtures";
import { scheduleInput } from "./schedule-fixtures";
import { workflowInput } from "./workflow-fixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

it.each(["schedules", "workflows"] as const)(
  "filters %s without hiding or resetting an open draft",
  async (kind) => {
    const f = await installFakeBridge([savedAgent()]);
    const saved =
      kind === "schedules"
        ? await f.scheduleStore.create(scheduleInput({ name: "Daily review" }))
        : await f.workflowStore.create(workflowInput({ name: "Daily review" }));
    location.hash = `#/${kind}/${saved.id}`;
    render(createElement(App));
    const name = await screen.findByRole("textbox", { name: S[kind].form.name });
    await waitFor(() => expect((name as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(name, { target: { value: "Unsaved revision" } });
    const finder = screen.getByRole("searchbox", {
      name: kind === "schedules" ? screenCopy.searchSchedules : screenCopy.searchWorkflows,
    });
    fireEvent.change(finder, { target: { value: "no such automation" } });
    expect(screen.getByText(screenCopy.noMatches)).toBeTruthy();
    expect((name as HTMLInputElement).value).toBe("Unsaved revision");
    expect(
      within(screen.getByRole("complementary", { name: S[kind].title })).queryByRole("link", {
        name: saved.name,
      }),
    ).toBeNull();
    fireEvent.keyDown(finder, { key: "Escape" });
    expect(
      within(screen.getByRole("complementary", { name: S[kind].title })).getByRole("link", {
        name: saved.name,
      }),
    ).toBeTruthy();
    expect((name as HTMLInputElement).value).toBe("Unsaved revision");
  },
);

it("searches template contents and keeps an edited template mounted when the search changes", async () => {
  render(
    createElement(FilesScreen, {
      templates: [
        {
          id: "research",
          name: "Research",
          text: "Find primary sources",
          updatedAt: "2026-12-31T00:00:00Z",
        },
        {
          id: "review",
          name: "Review",
          text: "Inspect the changes",
          updatedAt: "2026-12-31T00:00:00Z",
        },
      ],
      loading: false,
      loadError: false,
      onRetry: vi.fn(),
      onSave: vi.fn(),
      onDelete: vi.fn(),
    }),
  );
  const search = screen.getByRole("searchbox", { name: screenCopy.searchTemplates });
  fireEvent.change(search, { target: { value: "PRIMARY" } });
  expect(screen.queryByRole("heading", { name: "Review" })).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: S.common.edit }));
  const input = screen.getByRole("textbox", { name: S.templates.name });
  fireEvent.change(input, { target: { value: "Draft name" } });
  fireEvent.change(search, { target: { value: "Inspect" } });
  expect((input as HTMLInputElement).value).toBe("Draft name");
  expect(input.isConnected).toBe(true);
  expect(screen.getByRole("heading", { name: "Review" })).toBeTruthy();
});

it("moves keyboard focus to a preference section without changing the route", async () => {
  history.replaceState(null, "", "#/profile");
  const scrollIntoView = vi.fn();
  render(
    createElement(
      "div",
      null,
      createElement(SectionNav, { items: [{ id: "preferences-target", label: "Preferences" }] }),
      createElement("section", { id: "preferences-target", tabIndex: -1 }, "Personal defaults"),
    ),
  );
  const target = document.getElementById("preferences-target")!;
  target.scrollIntoView = scrollIntoView;
  await userEvent.setup().click(screen.getByRole("button", { name: "Preferences" }));
  expect(document.activeElement).toBe(target);
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  expect(location.hash).toBe("#/profile");
});

it("starts a newly opened section at the top of the workspace", async () => {
  await installFakeBridge([savedAgent()]);
  location.hash = "#/files";
  render(createElement(App));
  await screen.findByRole("heading", { name: S.templates.title, level: 1 });
  const main = screen.getByRole("main");
  main.scrollTop = 400;
  document.documentElement.scrollTop = 400;
  await userEvent.setup().click(screen.getByRole("link", { name: S.nav.usage }));
  await screen.findByRole("heading", { name: S.usage.title, level: 1 });
  expect(main.scrollTop).toBe(0);
  expect(document.documentElement.scrollTop).toBe(0);
});

it.each(["#/agents/ada", "#/agents/ada/edit", "#/agents", "#/agents/new"])(
  "shows quick navigation only on saved-item views: %s",
  async (route) => {
    await installFakeBridge([savedAgent()]);
    location.hash = route;
    render(createElement(App));
    await waitFor(() => expect(document.querySelector(".app-shell")).toBeTruthy());
    if (route.startsWith("#/agents/ada")) {
      expect(
        await within(document.querySelector(".app-sidebar") as HTMLElement).findByRole("region", {
          name: S.nav.agentLibrary,
        }),
      ).toBeTruthy();
    } else {
      expect(
        within(document.querySelector(".app-sidebar") as HTMLElement).queryByRole("region", {
          name: S.nav.agentLibrary,
        }),
      ).toBeNull();
    }
  },
);
