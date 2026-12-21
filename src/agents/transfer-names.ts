import type { SavedAgent } from "./agent.js";
import type { AgentTransfer, ImportChoices } from "./transfer-types.js";
import { MAX_TRANSFER_NAME } from "./transfer-types.js";
import { S } from "../strings.js";

export const nameKey = (name: string) => name.trim().toLowerCase();
function withSuffix(name: string, suffix: string, max: number) {
  let base = name.slice(0, max - suffix.length).trimEnd();
  if (/[\uD800-\uDBFF]$/.test(base)) base = base.slice(0, -1);
  return base + suffix;
}
export function renameAgent(name: string, taken: ReadonlySet<string>): string {
  for (let index = 2; ; index++) {
    const candidate = withSuffix(name, ` (${index})`, MAX_TRANSFER_NAME);
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}
export function importedName(name: string, taken: ReadonlySet<string>, max: number): string {
  if (!taken.has(nameKey(name))) return name;
  for (let index = 1; ; index++) {
    const candidate = withSuffix(name, S.transfer.importedSuffix(index), max);
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}
export function importConflicts(plan: AgentTransfer, existing: readonly SavedAgent[]): Record<string, string> {
  const taken = new Set(existing.map((agent) => nameKey(agent.identity.name)));
  const conflicts: Record<string, string> = {};
  for (const { ref, agent } of plan.agents) {
    const key = nameKey(agent.identity.name);
    const match = existing.find((item) => nameKey(item.identity.name) === key);
    if (taken.has(key)) conflicts[ref] = match?.id ?? "";
    taken.add(key);
  }
  return conflicts;
}
export function skippedWorkflowNames(plan: AgentTransfer, choices: ImportChoices): string[] {
  return plan.workflows.filter((workflow) => workflow.steps.some((step) => choices[step.agentId] === "skip")).map((workflow) => workflow.name);
}
