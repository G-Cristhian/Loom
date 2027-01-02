// @vitest-environment jsdom
import { createElement, useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { RunHistory } from "../ui/src/schedules/run-history";
import { App } from "../ui/src/App";
import { RuleEditor } from "../ui/src/guardrails/rule-editor";
import { ReviewPage } from "../ui/src/guardrails/review-page";
import { Reply } from "../ui/src/sessions/session-chat";
import { S } from "../src/strings";
import type { GuardrailRule } from "../src/guardrails/guardrails";
import type { HeldItem } from "../src/guardrails/held-store";
import { installFakeBridge } from "./fake-bridge";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function Editor() {
  const [rules, setRules] = useState<GuardrailRule[]>([]);
  return createElement(RuleEditor, { rules, onChange: setRules });
}
const item: HeldItem = {
  id: "one",
  agentId: "ada",
  agentName: "Ada",
  source: "Workflow",
  createdAt: "2026-01-01T00:00:00.000Z",
  response: "Private reply",
  rules: ["Confidential"],
  deliveries: {},
};
it("adds, validates, disables and deletes a rule", async () => {
  const user = userEvent.setup();
  render(createElement(Editor));
  await user.click(screen.getByRole("button", { name: S.guardrails.add }));
  fireEvent.change(screen.getByRole("textbox", { name: S.guardrails.name }), {
    target: { value: "Private" },
  });
  fireEvent.change(screen.getByLabelText(S.guardrails.type), { target: { value: "regex" } });
  fireEvent.change(screen.getByLabelText(S.guardrails.pattern), { target: { value: "(a+)+" } });
  expect(screen.getByText(S.guardrails.regexGroups)).toBeTruthy();
  await user.click(screen.getByRole("checkbox", { name: S.guardrails.enabled }));
  expect(
    screen.getByRole("checkbox", { name: S.guardrails.enabled }).getAttribute("aria-checked"),
  ).toBe("false");
  await user.click(screen.getByRole("button", { name: S.guardrails.delete }));
  expect(screen.queryByRole("textbox", { name: S.guardrails.name })).toBeNull();
});
it("keeps an item after an approval error, then approves it", async () => {
  await installFakeBridge();
  const approve = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: { ok: false, error: "Delivery failed" } })
    .mockResolvedValue({ ok: true, value: { ok: true } });
  window.loom.guardrails = { ...window.loom.guardrails, approve };
  const reload = vi.fn();
  const user = userEvent.setup();
  render(createElement(ReviewPage, { items: [item], loading: false, error: false, reload }));
  expect(screen.getByText(S.guardrails.workflowNote)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: S.guardrails.approve }));
  expect(await screen.findByText("Delivery failed")).toBeTruthy();
  expect(screen.getByText("Private reply")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: S.guardrails.approve }));
  await waitFor(() => expect(reload).toHaveBeenCalledOnce());
});
it("confirms discard and renders the empty state", async () => {
  await installFakeBridge();
  const discard = vi.fn().mockResolvedValue({ ok: true, value: undefined });
  window.loom.guardrails = { ...window.loom.guardrails, discard };
  const reload = vi.fn();
  const user = userEvent.setup();
  const view = render(
    createElement(ReviewPage, { items: [item], loading: false, error: false, reload }),
  );
  await user.click(screen.getByRole("button", { name: S.guardrails.discard }));
  expect(discard).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole("dialog").querySelector('button[data-slot="button"]:last-child')!,
  );
  await waitFor(() => expect(discard).toHaveBeenCalledWith(item.id));
  view.rerender(createElement(ReviewPage, { items: [], loading: false, error: false, reload }));
  expect(screen.getByText(S.guardrails.empty)).toBeTruthy();
});
it.each([false, true])("shows the rule and %s held reply correctly", async (held) => {
  const message = {
    id: "m",
    role: "agent" as const,
    text: "Secret answer",
    createdAt: item.createdAt,
    guardrail: { held, rules: ["Private"] },
  };
  const user = userEvent.setup();
  render(createElement(Reply, { message, name: "Ada", source: true }));
  expect(
    screen.getByText(held ? S.guardrails.held("Private") : S.guardrails.flagged("Private")),
  ).toBeTruthy();
  if (held) {
    expect(screen.queryByText("Secret answer")).toBeNull();
    await user.click(screen.getByRole("button", { name: S.guardrails.show }));
  }
  expect(screen.getByText("Secret answer")).toBeTruthy();
});
it("shows blocked calls without hiding or flagging a safe reply", () => {
  render(
    createElement(Reply, {
      message: {
        id: "m",
        role: "agent",
        text: "Safe answer",
        createdAt: item.createdAt,
        guardrail: { rules: [], held: false, blocked: ["Private"] },
      },
      name: "Ada",
      source: true,
    }),
  );
  expect(screen.getByText("Blocked by: Private")).toBeTruthy();
  expect(screen.getByText("Safe answer")).toBeTruthy();
  expect(screen.queryByText(/Flagged by/)).toBeNull();
  expect(screen.queryByRole("button", { name: S.guardrails.show })).toBeNull();
});
it("shows both a blocked call and a separately held reply", () => {
  render(
    createElement(Reply, {
      message: {
        id: "m",
        role: "agent",
        text: "Private reply",
        createdAt: item.createdAt,
        guardrail: { rules: ["Reply rule"], held: true, blocked: ["Tool rule"] },
      },
      name: "Ada",
      source: true,
    }),
  );
  expect(screen.getByText("Blocked by: Tool rule")).toBeTruthy();
  expect(screen.getByText(S.guardrails.held("Reply rule"))).toBeTruthy();
  expect(screen.queryByText("Private reply")).toBeNull();
});

it("uses the rule editor in Settings and saves global rules", async () => {
  const bridge = await installFakeBridge();
  history.replaceState(null, "", "#/settings");
  const user = userEvent.setup();
  render(createElement(App));
  expect(await screen.findByText(S.guardrails.globalHint)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: S.guardrails.add }));
  fireEvent.change(screen.getByRole("textbox", { name: S.guardrails.name }), {
    target: { value: "Private" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: S.guardrails.pattern }), {
    target: { value: "private" },
  });
  await user.click(screen.getByRole("button", { name: S.guardrails.save }));
  await waitFor(() => expect(bridge.settings.setGuardrails).toHaveBeenCalledOnce());
  await waitFor(() => expect(bridge.settingsStore.current.guardrails?.[0].name).toBe("Private"));
  history.replaceState(null, "", "#/");
});
it("shows the waiting count in the rail", async () => {
  const bridge = await installFakeBridge();
  await bridge.held.add({
    agentId: "ada",
    agentName: "Ada",
    source: "Workflow",
    createdAt: item.createdAt,
    response: "Private",
    rules: ["Private"],
  });
  history.replaceState(null, "", "#/");
  render(createElement(App));
  await waitFor(() => expect(screen.getByRole("link", { name: /Review 1/ })).toBeTruthy());
});

it("shows held and flagged schedule run statuses with a link to Review", async () => {
  const bridge = await installFakeBridge();
  bridge.schedules.listRuns.mockResolvedValue({
    ok: true,
    value: [
      {
        id: "held",
        startedAt: item.createdAt,
        finishedAt: item.createdAt,
        status: "held",
        prompt: "Run",
        response: "Private",
        guardrail: { held: true, rules: ["Private"] },
      },
      {
        id: "flagged",
        startedAt: item.createdAt,
        finishedAt: item.createdAt,
        status: "ran",
        prompt: "Run",
        response: "Warning",
        guardrail: { held: false, rules: ["Warning"] },
      },
    ],
  });
  render(createElement(RunHistory, { id: "schedule" }));
  expect(await screen.findByText(S.schedules.history.status.held)).toBeTruthy();
  expect(screen.getByText(S.guardrails.flaggedStatus)).toBeTruthy();
  expect(screen.getByRole("link", { name: S.guardrails.openReview }).getAttribute("href")).toBe(
    "#/review",
  );
});

it("refreshes the rail when held items change without polling", async () => {
  const bridge = await installFakeBridge();
  history.replaceState(null, "", "#/");
  render(createElement(App));
  await waitFor(() => expect(bridge.guardrails.onHeldChanged).toHaveBeenCalled());
  const held = await bridge.held.add({
    agentId: "ada",
    agentName: "Ada",
    source: "Workflow",
    createdAt: item.createdAt,
    response: "Private",
    rules: ["Private"],
  });
  await waitFor(() => expect(screen.getByRole("link", { name: /Review 1/ })).toBeTruthy());
  await bridge.held.discard(held.id);
  await waitFor(() => expect(screen.getByRole("link", { name: "Review" })).toBeTruthy());
});

it("refreshes missed held changes on Review navigation and window focus", async () => {
  const bridge = await installFakeBridge();
  history.replaceState(null, "", "#/");
  render(createElement(App));
  await waitFor(() => expect(bridge.guardrails.listHeld).toHaveBeenCalled());
  bridge.guardrails.listHeld.mockResolvedValue({ ok: true, value: [item] });
  history.replaceState(null, "", "#/review");
  fireEvent(window, new HashChangeEvent("hashchange"));
  await waitFor(() => expect(screen.getByRole("link", { name: /Review 1/ })).toBeTruthy());
  bridge.guardrails.listHeld.mockResolvedValue({ ok: true, value: [] });
  fireEvent.focus(window);
  await waitFor(() => expect(screen.getByRole("link", { name: "Review" })).toBeTruthy());
  history.replaceState(null, "", "#/");
});
