import type { SessionSummary } from "../src/sessions/session.js";

export const usageNow = new Date(2026, 2, 10, 12, 30, 15, 123).getTime();
export const usageDay = 86_400_000;
export function usageSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return { id: "session", agentId: "ada", agentName: "Saved Ada", title: "Hello", preview: "Hello",
    createdAt: new Date(usageNow).toISOString(), updatedAt: new Date(usageNow).toISOString(), runs: [], ...overrides };
}
