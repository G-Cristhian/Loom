import { validTestCases, type AgentTestCase } from "../agent-tests/agent-tests.js";
import { resolve } from "node:path";
import { inside } from "../project-path.js";
import {
  agentDraft,
  createAgentDraft,
  DEFAULT_KNOWLEDGE_SEARCH,
  KNOWLEDGE_SEARCH_MODES,
  type SavedAgent,
} from "./agent.js";
import { record, validAgentInput } from "./agent-validation.js";
import { validateContextFiles } from "../context-files.js";
import { normalizeSchedule } from "../schedules/schedule-validation.js";
import type { SavedSchedule } from "../schedules/schedule.js";
import { normalizeWorkflow } from "../workflows/workflow-validation.js";
import type { SavedWorkflow } from "../workflows/workflow.js";
import { S } from "../strings.js";
import { object } from "../text-validation.js";
import {
  MAX_TRANSFER_AGENTS,
  MAX_TRANSFER_SCHEDULES,
  MAX_TRANSFER_BYTES,
  type AgentTransfer,
  type ImportPlan,
  type TransferSchedule,
} from "./transfer-types.js";

function pick(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const raw = record(value);
  return Object.fromEntries(
    keys.filter((key) => Object.hasOwn(raw, key)).map((key) => [key, raw[key]]),
  );
}

function project(value: unknown, shape: unknown): unknown {
  if (!shape || typeof shape !== "object" || Array.isArray(shape)) return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const raw = record(value);
  return Object.fromEntries(
    Object.entries(record(shape))
      .filter(([key]) => Object.hasOwn(raw, key))
      .map(([key, template]) => [key, project(raw[key], template)]),
  );
}
function portableAgent(value: unknown): unknown {
  const draft = record(project(value, createAgentDraft()));
  const rawAgent = record(value);
  if (Object.hasOwn(rawAgent, "guardrails")) draft.guardrails = rawAgent.guardrails;
  if (Object.hasOwn(rawAgent, "helpers")) draft.helpers = rawAgent.helpers;
  if (Object.hasOwn(draft, "identity") && draft.identity && typeof draft.identity === "object") {
    const { description, icon, cover } = createAgentDraft().identity;
    draft.identity = { description, icon, cover, ...draft.identity };
  }
  if (Object.hasOwn(draft, "backend"))
    draft.backend = pick(draft.backend, ["id", "model", "authMethod"]);
  const tools = record(draft.tools);
  if (Array.isArray(tools.custom))
    tools.custom = tools.custom.map((value) => {
      const raw = record(value);
      const tool = pick(raw, [
        "id",
        "name",
        "description",
        "type",
        ...(raw.type === "http"
          ? ["url", "method", "headers"]
          : raw.type === "script"
            ? ["path", "args"]
            : raw.type === "file"
              ? ["path"]
              : []),
      ]);
      if (Array.isArray(tool.headers))
        tool.headers = tool.headers.map((header) => pick(header, ["name", "value"]));
      return tool;
    });
  return draft;
}
function portableSchedule(value: unknown): TransferSchedule {
  const raw = pick(value, ["name", "prompt", "enabled", "trigger", "output"]);
  if (Object.hasOwn(raw, "trigger"))
    raw.trigger = pick(
      raw.trigger,
      record(raw.trigger).kind === "interval"
        ? ["kind", "every", "unit"]
        : record(raw.trigger).kind === "watch"
          ? ["kind", "folder", "pattern"]
          : ["kind", "expression"],
    );
  if (raw.output !== undefined) raw.output = pick(object(raw.output), ["file", "notify"]);
  const {
    agentId: _agent,
    projectId: _project,
    output,
    ...schedule
  } = normalizeSchedule({ ...raw, agentId: "a1" });
  return { ...schedule, ...(output ? { output: pick(output, ["file", "notify"]) } : {}) };
}
function portableWorkflow(value: unknown) {
  const raw = pick(value, ["name", "steps"]);
  if (Array.isArray(raw.steps))
    raw.steps = raw.steps.map((step) => {
      const value = pick(step, [
        "id",
        "agentId",
        "prompt",
        "pauseForReview",
        "condition",
        "parallel",
      ]);
      if (value.condition !== undefined)
        value.condition = pick(object(value.condition), [
          "mode",
          "pattern",
          "ignoreCase",
          "onMatch",
          "onNoMatch",
        ]);
      return value;
    });
  return normalizeWorkflow(raw);
}

export function mapHelperIds(
  ids: readonly string[],
  refs: ReadonlyMap<string, string>,
  exclude?: string,
): string[] {
  return ids.flatMap((id) => {
    const mapped = refs.get(id);
    return mapped && mapped !== exclude ? [mapped] : [];
  });
}

export function buildExport(
  agents: readonly SavedAgent[],
  schedules: readonly SavedSchedule[],
  workflows: readonly SavedWorkflow[],
  exportedAt: string,
  tests: ReadonlyMap<string, AgentTestCase[]> = new Map(),
): { file: AgentTransfer; skippedWorkflows: number } {
  const refs = new Map(agents.map((agent, index) => [agent.id, `a${index + 1}`]));
  const included = workflows.filter((workflow) =>
    workflow.steps.every((step) => refs.has(step.agentId)),
  );
  return {
    file: {
      format: "loom-agents",
      version: 1,
      exportedAt,
      agents: agents.map((agent) => {
        const helpers = agent.helpers && {
          ...agent.helpers,
          agentIds: mapHelperIds(agent.helpers.agentIds, refs),
        };
        const portable = portableAgent({ ...agent, ...(helpers ? { helpers } : {}) });
        return {
          ref: refs.get(agent.id)!,
          agent: agentDraft(portable as SavedAgent),
          contextFiles: [...agent.contextFiles],
          schedules: schedules
            .filter((schedule) => schedule.agentId === agent.id)
            .map(portableSchedule),
          ...(tests.has(agent.id) ? { tests: tests.get(agent.id)! } : {}),
        };
      }),
      workflows: included.map((workflow) => {
        const stepRefs = new Map(workflow.steps.map((step, index) => [step.id, `s${index + 1}`]));
        const target = (id: string) => (id === "end" ? id : stepRefs.get(id)!);
        return portableWorkflow({
          name: workflow.name,
          steps: workflow.steps.map((step) => ({
            ...step,
            id: stepRefs.get(step.id)!,
            agentId: refs.get(step.agentId)!,
            ...(step.condition
              ? {
                  condition: {
                    ...step.condition,
                    onMatch: target(step.condition.onMatch),
                    ...(step.condition.onNoMatch === undefined
                      ? {}
                      : { onNoMatch: target(step.condition.onNoMatch) }),
                  },
                }
              : {}),
          })),
        });
      }),
    },
    skippedWorkflows: workflows.length - included.length,
  };
}

export function parseImport(text: string, root: string): ImportPlan {
  const errors: string[] = [];
  const unsafePath = (path: string) =>
    /^[\\/]{2}/.test(path) || inside(resolve(root), resolve(path));
  if (typeof text !== "string") return { ok: false, errors: [S.transfer.invalidJson] };
  if (Buffer.byteLength(text, "utf8") > MAX_TRANSFER_BYTES)
    return { ok: false, errors: [S.transfer.tooLarge] };
  let raw: Record<string, unknown>;
  try {
    raw = record(JSON.parse(text));
  } catch {
    return { ok: false, errors: [S.transfer.invalidJson] };
  }
  if (raw.format !== "loom-agents") errors.push(S.transfer.badFormat);
  if (raw.version !== 1) errors.push(S.transfer.badVersion);
  if (typeof raw.exportedAt !== "string" || !Number.isFinite(Date.parse(raw.exportedAt)))
    errors.push(S.transfer.badDate);
  if (!Array.isArray(raw.agents)) errors.push(S.transfer.badAgents);
  if (Array.isArray(raw.agents) && raw.agents.length > MAX_TRANSFER_AGENTS)
    errors.push(S.transfer.tooManyAgents);
  if (!Array.isArray(raw.workflows)) errors.push(S.transfer.badWorkflows);
  if (errors.length) return { ok: false, errors };
  const plan: AgentTransfer = {
    format: "loom-agents",
    version: 1,
    exportedAt: raw.exportedAt as string,
    agents: [],
    workflows: [],
  };
  const refs = new Set<string>();
  for (const [index, value] of (raw.agents as unknown[]).entries()) {
    const entry = record(value);
    const label = index + 1;
    if (
      typeof entry.ref !== "string" ||
      !/^a[1-9][0-9]{0,5}$/.test(entry.ref) ||
      refs.has(entry.ref)
    ) {
      errors.push(S.transfer.badRef(label));
      continue;
    }
    refs.add(entry.ref);
    const agent = record(portableAgent(entry.agent));
    if (
      !KNOWLEDGE_SEARCH_MODES.includes(
        agent.knowledgeSearch as (typeof KNOWLEDGE_SEARCH_MODES)[number],
      )
    )
      agent.knowledgeSearch = DEFAULT_KNOWLEDGE_SEARCH;
    if (!validAgentInput(agent)) {
      errors.push(S.transfer.badAgent(label));
      continue;
    }
    let contextFiles: string[];
    try {
      contextFiles = validateContextFiles(entry.contextFiles);
      if (contextFiles.some(unsafePath)) {
        errors.push(S.transfer.unsafePaths(label));
        continue;
      }
    } catch {
      errors.push(S.transfer.badPaths(label));
      continue;
    }
    if (!Array.isArray(entry.schedules)) {
      errors.push(S.transfer.badSchedules(label));
      continue;
    }
    if (entry.schedules.length > MAX_TRANSFER_SCHEDULES) {
      errors.push(S.transfer.tooManySchedules(label));
      continue;
    }
    const schedules: TransferSchedule[] = [];
    for (const [scheduleIndex, schedule] of entry.schedules.entries()) {
      try {
        const portable = portableSchedule(schedule);
        if (portable.trigger.kind === "watch" && unsafePath(portable.trigger.folder)) {
          errors.push(S.transfer.unsafePaths(label));
          continue;
        }
        schedules.push(portable);
      } catch {
        errors.push(S.transfer.badSchedule(label, scheduleIndex + 1));
      }
    }
    if (entry.tests !== undefined && !validTestCases(entry.tests)) {
      errors.push(S.transfer.badAgent(label));
      continue;
    }
    plan.agents.push({
      ref: entry.ref,
      agent,
      contextFiles,
      schedules,
      ...(entry.tests === undefined ? {} : { tests: entry.tests }),
    });
  }
  for (const [index, value] of (raw.workflows as unknown[]).entries()) {
    try {
      const workflow = portableWorkflow(value);
      if (workflow.steps.some((step) => !refs.has(step.agentId)))
        errors.push(S.transfer.danglingRef(index + 1));
      else plan.workflows.push(workflow);
    } catch {
      errors.push(S.transfer.badWorkflow(index + 1));
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, plan };
}
