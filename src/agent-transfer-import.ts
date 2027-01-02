import { agentDraft } from "./agents/agent.js";
import type { AgentFileStore } from "./agent-files.js";
import type { ScheduleFileStore } from "./schedule-files.js";
import type { WorkflowFileStore } from "./workflow-files.js";
import { mapHelperIds, parseImport } from "./agents/agent-transfer.js";
import { importedName, importConflicts, nameKey, importNames } from "./agents/transfer-names.js";
import type { AgentImportResult, ImportChoices, ImportPreview } from "./agents/transfer-types.js";
import { record } from "./agents/agent-validation.js";
import { MAX_SCHEDULE_NAME } from "./schedules/schedule.js";
import { MAX_WORKFLOW_NAME } from "./workflows/workflow.js";
import { S } from "./strings.js";

export interface TransferStores {
  root: string;
  agents: Pick<AgentFileStore, "list" | "save"> &
    Partial<Pick<AgentFileStore, "readTests" | "saveTests">>;
  schedules: Pick<ScheduleFileStore, "list" | "importDisabled">;
  workflows: Pick<WorkflowFileStore, "list" | "create">;
}

export async function previewImport(
  text: string,
  agents: TransferStores["agents"],
  root: string,
): Promise<ImportPreview> {
  const parsed = parseImport(text, root);
  if (!parsed.ok) return { ...parsed, conflicts: {} };
  const existing = await agents.list();
  return {
    ...parsed,
    conflicts: importConflicts(parsed.plan, existing),
    existingNames: existing.map((agent) => agent.identity.name),
  };
}

export async function importAgents(
  text: string,
  rawChoices: unknown,
  stores: TransferStores,
): Promise<AgentImportResult> {
  const result: AgentImportResult = {
    agents: 0,
    schedules: 0,
    workflows: 0,
    savedAgentNames: [],
    skippedAgents: 0,
    skippedWorkflows: [],
    errors: [],
  };
  const parsed = parseImport(text, stores.root);
  if (!parsed.ok) return { ...result, errors: parsed.errors };
  const plan = parsed.plan;
  const raw = record(rawChoices);
  if (
    !rawChoices ||
    Array.isArray(rawChoices) ||
    typeof rawChoices !== "object" ||
    Object.entries(raw).some(
      ([ref, choice]) =>
        !plan.agents.some((agent) => agent.ref === ref) ||
        !["skip", "rename", "replace"].includes(choice as string),
    )
  ) {
    return { ...result, errors: [S.transfer.invalidChoices] };
  }
  const choices = raw as ImportChoices;
  try {
    const existing = await stores.agents.list();
    const conflicts = importConflicts(plan, existing);
    const replacements = new Set<string>();
    for (const entry of plan.agents) {
      if (choices[entry.ref] !== "replace") continue;
      const previous = existing.find(
        (agent) => nameKey(agent.identity.name) === nameKey(entry.agent.identity.name),
      );
      if (!previous) return { ...result, errors: [S.transfer.invalidChoices] };
      if (replacements.has(previous.id))
        return { ...result, errors: [S.transfer.duplicateReplace] };
      replacements.add(previous.id);
    }
    if (plan.agents.some(({ ref }) => choices[ref] === "replace" && !conflicts[ref])) {
      return { ...result, errors: [S.transfer.invalidChoices] };
    }
    const names = importNames(
      plan,
      existing.map((agent) => agent.identity.name),
      choices,
    );
    const operations = plan.agents
      .filter(({ ref }) => choices[ref] !== "skip")
      .map((entry) => ({
        entry,
        name: names[entry.ref],
        previous:
          choices[entry.ref] === "replace"
            ? existing.find((agent) => agent.id === conflicts[entry.ref])
            : undefined,
      }));
    const scheduleNames = new Set(
      (await stores.schedules.list()).map((item) => nameKey(item.name)),
    );
    const workflowNames = new Set(
      (await stores.workflows.list()).map((item) => nameKey(item.name)),
    );
    result.skippedAgents = plan.agents.length - operations.length;
    const ids = new Map<string, string>();
    const imported = new Map<string, Awaited<ReturnType<TransferStores["agents"]["save"]>>>();
    for (const { entry, previous, name } of operations) {
      const draft = {
        ...entry.agent,
        ...(entry.agent.helpers ? { helpers: { ...entry.agent.helpers, agentIds: [] } } : {}),
        identity: { ...entry.agent.identity, name },
      };
      const saved = await stores.agents.save(
        previous
          ? {
              ...draft,
              id: previous.id,
              createdAt: previous.createdAt,
              hasApiKey: previous.hasApiKey,
            }
          : draft,
        undefined,
        { imported: true, contextFiles: entry.contextFiles },
      );
      if (entry.tests !== undefined && stores.agents.saveTests)
        await stores.agents.saveTests(saved.id, entry.tests);
      ids.set(entry.ref, saved.id);
      imported.set(entry.ref, saved);
      result.agents++;
      result.savedAgentNames.push(saved.identity.name);
    }
    for (const { entry } of operations) {
      const saved = imported.get(entry.ref)!;
      const helperIds = mapHelperIds(entry.agent.helpers?.agentIds ?? [], ids, saved.id);
      if (helperIds.length) {
        const draft = {
          ...agentDraft(saved),
          helpers: { ...entry.agent.helpers!, agentIds: helperIds },
          id: saved.id,
          createdAt: saved.createdAt,
          hasApiKey: saved.hasApiKey,
        };
        await stores.agents.save(draft, undefined, {
          imported: true,
          contextFiles: entry.contextFiles,
        });
      }
    }
    for (const { entry } of operations)
      for (const schedule of entry.schedules) {
        const name = importedName(schedule.name, scheduleNames, MAX_SCHEDULE_NAME);
        await stores.schedules.importDisabled({
          ...schedule,
          name,
          agentId: ids.get(entry.ref)!,
          enabled: false,
        });
        scheduleNames.add(nameKey(name));
        result.schedules++;
      }
    for (const workflow of plan.workflows) {
      if (workflow.steps.some((step) => !ids.has(step.agentId))) {
        result.skippedWorkflows.push(workflow.name);
        continue;
      }
      const name = importedName(workflow.name, workflowNames, MAX_WORKFLOW_NAME);
      await stores.workflows.create({
        name,
        steps: workflow.steps.map((step) => ({ ...step, agentId: ids.get(step.agentId)! })),
      });
      workflowNames.add(nameKey(name));
      result.workflows++;
    }
  } catch {
    result.errors.push(S.transfer.importError);
  }
  return result;
}
