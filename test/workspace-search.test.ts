// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { savedAgent } from "./agent-fixtures.js";
import { installFakeBridge, textbox } from "./fake-bridge.js";
import { scheduleInput } from "./schedule-fixtures.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

const text = S.workspaceSearch;
const input = () => screen.getByRole("combobox", { name: text.label }) as HTMLInputElement;
const options = () =>
  within(screen.getByRole("listbox", { name: text.results })).queryAllByRole("option");
const hrefs = () => options().map((option) => option.getAttribute("href"));

async function show() {
  const bridge = await installFakeBridge(
    [savedAgent()],
    [{ type: "code", name: "Ada notes" }],
    [{ name: "Adapters", type: "code", members: [] }],
  );
  await bridge.scheduleStore.create(scheduleInput({ name: "Ada daily" }));
  bridge.sessions.search.mockResolvedValue({
    ok: true,
    value: {
      more: false,
      results: [
        {
          id: "talk",
          title: "Talk",
          agentName: "Grace",
          updatedAt: "2026-01-01T00:00:00.000Z",
          snippet: {
            before: "Ask ",
            match: "Ada",
            after: " first",
            cutBefore: false,
            cutAfter: false,
          },
        },
      ],
    },
  });
  const user = userEvent.setup();
  render(createElement(App));
  await screen.findByRole("link", { name: "Ada notes" });
  return { bridge, user };
}

it("finds items of every kind by name and sessions by their text", async () => {
  const { bridge, user } = await show();
  await user.type(input(), " ADA");
  await waitFor(() =>
    expect(hrefs()).toEqual([
      "#/agents/ada",
      "#/projects/ada-notes",
      "#/teams/adapters",
      "#/schedules/ada-daily",
      "#/sessions/talk",
    ]),
  );
  expect(options().at(-1)!.textContent).toBe("TalkAsk Ada first");
  expect(bridge.sessions.search).toHaveBeenLastCalledWith("ADA");
});

it("moves with the arrow keys, opens with Enter and clears itself", async () => {
  const { user } = await show();
  await user.type(input(), "ada");
  await waitFor(() => expect(options()).toHaveLength(5));
  await user.keyboard("{ArrowDown}");
  expect(options()[1].getAttribute("aria-selected")).toBe("true");
  expect(input().getAttribute("aria-activedescendant")).toBe(options()[1].id);
  await user.keyboard("{ArrowUp}{ArrowUp}");
  expect(options()[4].getAttribute("aria-selected")).toBe("true");
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => expect(location.hash).toBe("#/agents/ada"));
  expect(input().value).toBe("");
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("closes with Escape or when focus leaves, keeping the words", async () => {
  const { user } = await show();
  await user.type(input(), "ada");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(input().value).toBe("ada");
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("listbox")).toBeTruthy();
  await user.tab();
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("says when nothing matches or a list cannot be searched", async () => {
  const { bridge, user } = await show();
  bridge.sessions.search.mockResolvedValue({ ok: true, value: { more: false, results: [] } });
  await user.type(input(), "zzz");
  expect(await screen.findByText(text.empty)).toBeTruthy();
  await user.clear(input());
  bridge.workflows.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.type(input(), "zzz");
  expect(await screen.findByText(text.error)).toBeTruthy();
});

it("asks before a result leaves an unsaved draft", async () => {
  history.replaceState(null, "", "#/projects/new");
  const bridge = await installFakeBridge([savedAgent()]);
  const user = userEvent.setup();
  render(createElement(App));
  await waitFor(() => expect(bridge.list).toHaveBeenCalled());
  await user.click(screen.getByRole("radio", { name: S.types.other }));
  await user.type(textbox(S.projects.fields.name), "Draft");
  await user.type(input(), "ada");
  await user.click(await screen.findByRole("option", { name: /Ada/ }));
  expect(await screen.findByRole("dialog", { name: S.builder.leaveTitle })).toBeTruthy();
});
