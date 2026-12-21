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
  const seen = new Set<string>();
  for (const { ref, agent } of plan.agents) {
    const key = nameKey(agent.identity.name);
    const match = existing.find((item) => nameKey(item.identity.name) === key);
    if (taken.has(key)) conflicts[ref] = !seen.has(key) ? match?.id ?? "" : "";
    taken.add(key);
    seen.add(key);
  }
  return conflicts;
}
/** Allocate all selected names together, in file order, for both preview and save. */
export function importNames(plan: AgentTransfer, existingNames: readonly string[], choices: ImportChoices): Record<string, string> {
  const taken = new Set(existingNames.map(nameKey));
  const names: Record<string, string> = {};
  for (const { ref, agent } of plan.agents) {
    if (choices[ref] === "skip") continue;
    const original = agent.identity.name;
    const name = choices[ref] !== "replace" && taken.has(nameKey(original)) ? renameAgent(original, taken) : original;
    names[ref] = name;
    taken.add(nameKey(name));
  }
  return names;
}
export function skippedWorkflowNames(plan: AgentTransfer, choices: ImportChoices): string[] {
  return plan.workflows.filter((workflow) => workflow.steps.some((step) => choices[step.agentId] === "skip")).map((workflow) => workflow.name);
}
