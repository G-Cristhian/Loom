// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";
import { scheduleInput, scheduleRun } from "./schedule-fixtures.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

const text = S.notifications;

it("says when there are no notifications", async () => {
  await installFakeBridge();
  render(createElement(App));
  await userEvent.setup().click(screen.getByRole("button", { name: text.title }));
  expect(await within(screen.getByRole("menu")).findByText(text.empty)).toBeTruthy();
});

it("counts held items and links them with failed runs", async () => {
  const bridge = await installFakeBridge([savedAgent()]);
  const { id } = await bridge.scheduleStore.create(scheduleInput({ name: "Nightly" }));
  bridge.schedules.listRuns.mockResolvedValue({
    ok: true,
    value: [
      scheduleRun({
        status: "failed",
        startedAt: new Date().toISOString(),
        finishedAt: undefined,
        error: "Timed out",
      }),
    ],
  });
  bridge.guardrails.listHeld.mockResolvedValue({
    ok: true,
    value: [
      {
        id: "held",
        agentId: "ada",
        agentName: "Ada",
        source: "session",
        createdAt: new Date().toISOString(),
        response: "Reply",
        rules: [],
        deliveries: {},
      },
    ],
  });
  history.replaceState(null, "", "#/files");
  render(createElement(App));
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: text.waiting(1) }));
  const menu = within(screen.getByRole("menu"));
  const failed = await menu.findByRole("menuitem", { name: /Nightly/ });
  expect(failed.getAttribute("href")).toBe(`#/schedules/${id}`);
  expect(failed.textContent).toContain(S.home.attention.scheduleFailed);
  expect(menu.queryByText(text.empty)).toBeNull();
  await user.click(menu.getByRole("menuitem", { name: new RegExp(text.held(1)) }));
  expect(location.hash).toBe("#/review");
});

it("says when notifications could not be loaded instead of claiming there are none", async () => {
  const bridge = await installFakeBridge();
  bridge.sessions.list.mockResolvedValue({ ok: false, code: "storage" } as never);
  render(createElement(App));
  await userEvent.setup().click(screen.getByRole("button", { name: text.title }));
  const menu = within(screen.getByRole("menu"));
  expect((await menu.findByRole("alert")).textContent).toBe(text.loadError);
  expect(menu.queryByText(text.empty)).toBeNull();
});
