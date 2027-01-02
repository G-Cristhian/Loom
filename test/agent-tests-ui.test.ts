// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TestsPanel } from "../ui/src/agent-tests/tests-panel";
import { S } from "../src/strings";
import { installFakeBridge } from "./fake-bridge";
import { draft } from "./agent-fixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("shows the empty state, saves a case, and confirms the estimate before running", async () => {
  const fake = await installFakeBridge();
  const agent = await fake.store.save(draft());
  const user = userEvent.setup();
  render(createElement(TestsPanel, { agent }));
  expect(await screen.findByText(S.agentTests.empty)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: S.agentTests.add }));
  fireEvent.change(screen.getByLabelText(S.agentTests.name), { target: { value: "Greeting" } });
  fireEvent.change(screen.getByLabelText(S.agentTests.prompt), { target: { value: "Hello?" } });
  fireEvent.change(screen.getByLabelText(S.agentTests.kind), { target: { value: "regex" } });
  expect(screen.getByLabelText(S.agentTests.ignoreCase)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(S.agentTests.value), { target: { value: "hello" } });
  await user.click(screen.getByRole("button", { name: S.agentTests.save }));
  expect(await screen.findByText("Greeting")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: S.agentTests.runAll }));
  expect(screen.getByText(S.agentTests.estimate(1, 0))).toBeTruthy();
  expect(screen.getByRole("button", { name: S.agentTests.confirm })).toBeTruthy();
});
it("shows progress, per-check results and history", async () => {
  const fake = await installFakeBridge();
  const agent = await fake.store.save(draft());
  const item = {
    id: "one",
    name: "Greeting",
    prompt: "Hello?",
    checks: [{ kind: "contains" as const, value: "hello" }],
  };
  await fake.store.saveTests(agent.id, [item]);
  const result = {
    caseId: item.id,
    name: item.name,
    status: "failed" as const,
    checks: [{ check: item.checks[0], passed: false, reason: "Not found" }],
    answer: "Goodbye",
    durationMs: 20,
  };
  let progress!: Parameters<typeof window.loom.agentTests.onProgress>[0];
  let finish!: (value: Awaited<ReturnType<typeof window.loom.agentTests.run>>) => void;
  window.loom.agentTests.onProgress = (callback) => {
    progress = callback;
    return () => {};
  };
  window.loom.agentTests.run = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const user = userEvent.setup();
  render(createElement(TestsPanel, { agent }));
  await screen.findByText("Greeting");
  await user.click(screen.getByRole("button", { name: S.agentTests.runAll }));
  await user.click(screen.getByRole("button", { name: S.agentTests.confirm }));
  expect((await screen.findByRole("status")).textContent).toContain(S.agentTests.running(0, 1));
  const run = { id: "run", startedAt: new Date().toISOString(), results: [result] };
  progress({ agentId: agent.id, run, running: true, total: 1 });
  finish({ ok: true, value: run });
  await waitFor(() => expect(screen.getByText(S.agentTests.passCount(0, 1))).toBeTruthy());
  expect(screen.getAllByText("Not found").length).toBeGreaterThan(0);
});
