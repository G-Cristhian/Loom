import type { AgentFileStore } from "./agent-files.js";
import type { ScheduleFileStore } from "./schedule-files.js";
import type { WorkflowFileStore } from "./workflow-files.js";
import { parseImport } from "./agents/agent-transfer.js";
import { importedName, importConflicts, nameKey, renameAgent, skippedWorkflowNames } from "./agents/transfer-names.js";
import type { AgentImportResult, ImportChoices, ImportPreview } from "./agents/transfer-types.js";
import { record } from "./agents/agent-validation.js";
import { MAX_SCHEDULE_NAME } from "./schedules/schedule.js";
import { MAX_WORKFLOW_NAME } from "./workflows/workflow.js";
import { S } from "./strings.js";

export interface TransferStores {
  agents: Pick<AgentFileStore, "list" | "save">;
  schedules: Pick<ScheduleFileStore, "list" | "importDisabled">;
  workflows: Pick<WorkflowFileStore, "list" | "create">;
}

export async function previewImport(text: string, agents: TransferStores["agents"]): Promise<ImportPreview> {
  const parsed = parseImport(text);
  return { ...parsed, conflicts: parsed.ok ? importConflicts(parsed.plan, await agents.list()) : {} };
}

/** Reparse untrusted text in main. Counts describe committed items even on failure. */
export async function importAgents(text: string, rawChoices: unknown, stores: TransferStores): Promise<AgentImportResult> {
  const result: AgentImportResult = { agents: 0, schedules: 0, workflows: 0, skippedAgents: 0, skippedWorkflows: [], errors: [] };
  const parsed = parseImport(text);
  if (!parsed.ok) return { ...result, errors: parsed.errors };
  const plan = parsed.plan;
  const raw = record(rawChoices);
  if (!rawChoices || Array.isArray(rawChoices) || typeof rawChoices !== "object" || Object.entries(raw).some(([ref, choice]) =>
    !plan.agents.some((agent) => agent.ref === ref) || !["skip", "rename", "replace"].includes(choice as string))) {
    return { ...result, errors: [S.transfer.invalidChoices] };
  }
  const choices = raw as ImportChoices;
  try {
    const existing = await stores.agents.list();
    const names = new Set(existing.map((agent) => nameKey(agent.identity.name)));
    const operations = plan.agents.filter(({ ref }) => choices[ref] !== "skip").map((entry) => {
      const name = entry.agent.identity.name;
      const previous = choices[entry.ref] === "replace" ? existing.find((agent) => nameKey(agent.identity.name) === nameKey(name)) : undefined;
      const renamed = !previous && names.has(nameKey(name)) ? renameAgent(name, names) : name;
      names.add(nameKey(renamed));
      return { entry, previous, name: renamed };
    });
    if (operations.some(({ entry, previous }) => choices[entry.ref] === "replace" && !previous)) {
      return { ...result, errors: [S.transfer.invalidChoices] };
    }
    const scheduleNames = new Set((await stores.schedules.list()).map((item) => nameKey(item.name)));
    const workflowNames = new Set((await stores.workflows.list()).map((item) => nameKey(item.name)));
    result.skippedAgents = plan.agents.length - operations.length;
    result.skippedWorkflows = skippedWorkflowNames(plan, choices);
    const ids = new Map<string, string>();
    for (const { entry, previous, name } of operations) {
      const draft = { ...entry.agent, identity: { ...entry.agent.identity, name } };
      const saved = await stores.agents.save(previous ? { ...draft, id: previous.id, createdAt: previous.createdAt, hasApiKey: previous.hasApiKey } : draft,
        undefined, { imported: true, contextFiles: entry.contextFiles });
      ids.set(entry.ref, saved.id);
      result.agents++;
    }
    for (const { entry } of operations) for (const schedule of entry.schedules) {
      const name = importedName(schedule.name, scheduleNames, MAX_SCHEDULE_NAME);
      await stores.schedules.importDisabled({ ...schedule, name, agentId: ids.get(entry.ref)!, enabled: false });
      scheduleNames.add(nameKey(name));
      result.schedules++;
    }
    for (const workflow of plan.workflows) {
      if (workflow.steps.some((step) => !ids.has(step.agentId))) continue;
      const name = importedName(workflow.name, workflowNames, MAX_WORKFLOW_NAME);
      await stores.workflows.create({ name, steps: workflow.steps.map((step) => ({ ...step, agentId: ids.get(step.agentId)! })) });
      workflowNames.add(nameKey(name));
      result.workflows++;
    }
  } catch { result.errors.push(S.transfer.importError); }
  return result;
}
