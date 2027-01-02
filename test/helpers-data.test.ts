import { expect, it } from "vitest";
import { recoverAgent, validAgentInput } from "../src/agents/agent-validation.js";
import { normalizeSession } from "../src/sessions/session.js";
import { normalizeTrace } from "../src/sessions/session-trace.js";
import { agentInput, savedAgent } from "./agent-fixtures.js";

it("loads old agents, sessions and traces without helper fields", () => {
  const agent = savedAgent();
  expect(recoverAgent(agent)?.helpers).toBeUndefined();
  const date = "2026-01-01T00:00:00.000Z";
  const session = normalizeSession({
    id: "session",
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    title: "Hello",
    createdAt: date,
    updatedAt: date,
    messages: [],
  });
  expect(session.parentSessionId).toBeUndefined();
  expect(session.childSessionIds).toBeUndefined();
  expect(
    normalizeTrace({
      version: 1,
      sessionId: "session",
      startedAt: date,
      end: { reason: "finished" },
      steps: [],
    }).steps,
  ).toEqual([]);
});

it("rejects direct self references and invalid limits on save", () => {
  const agent = agentInput(savedAgent());
  expect(validAgentInput({ ...agent, helpers: { agentIds: [agent.id], maxCalls: 5 } })).toBe(false);
  for (const maxCalls of [0, 21, 1.5])
    expect(validAgentInput({ ...agent, helpers: { agentIds: [], maxCalls } })).toBe(false);
  expect(validAgentInput({ ...agent, helpers: { agentIds: ["other"], maxCalls: 20 } })).toBe(true);
});
