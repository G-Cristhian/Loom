import { agentDraft, type AgentDraft, type SavedAgent } from "./agent.js";
import { coverFor, coverLabel } from "./agent-covers.js";
import { HARNESS_BLOCKS, MEMORY_CATEGORIES, modelLabel } from "./agent-data.js";
import { lineDiff, type LineDiff } from "../sessions/line-diff.js";
import { S } from "../strings.js";

export interface VersionState extends Pick<SavedAgent, "contextFiles" | "knowledgeBase"> {
  agent: AgentDraft;
}
export type VersionReason = "save" | "restore" | "import" | "before";
export interface AgentVersion extends VersionState {
  version: 1;
  savedAt: string;
  reason: VersionReason;
  restoredFrom?: string;
}
export interface VersionChange {
  field: string;
  label: string;
  kind: "changed" | "added" | "removed";
  before: string;
  after: string;
  count?: number;
  diff?: LineDiff;
}
export interface VersionEntry {
  file: string;
  savedAt: string;
  reason: VersionReason;
  summary: string;
  restoredFrom?: string;
}
export interface VersionList {
  versions: VersionEntry[];
  skipped: number;
}
export interface VersionDetail {
  file: string;
  version: AgentVersion;
  changes: VersionChange[];
  comparison: "first" | "unavailable" | "previous";
}

export function versionState(
  agent: AgentDraft & Pick<SavedAgent, "contextFiles" | "knowledgeBase">,
): VersionState {
  return {
    agent: agentDraft(agent),
    contextFiles: agent.contextFiles,
    ...(agent.knowledgeBase ? { knowledgeBase: agent.knowledgeBase } : {}),
  };
}

export function stateFromVersion(version: VersionState): VersionState {
  return versionState({
    ...version.agent,
    contextFiles: version.contextFiles,
    knowledgeBase: version.knowledgeBase,
  });
}

export function versionEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right) && left.length !== right.length) return false;
  const a = left as Record<string, unknown>,
    b = right as Record<string, unknown>;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((key) => Object.hasOwn(b, key) && versionEqual(a[key], b[key]))
  );
}

const text = S.agents.versions;
const coverName = (identity: AgentDraft["identity"]) =>
  identity.cover ? coverLabel(coverFor(identity)) : S.identity.autoCover;
export function versionChanges(
  older: VersionState,
  newer: VersionState,
  includeDiff = true,
): VersionChange[] {
  const changes: VersionChange[] = [];
  const a = older.agent,
    b = newer.agent;
  const value = (v: string | boolean) =>
    typeof v === "boolean" ? (v ? text.enabled : text.disabled) : v;
  function field(
    key: string,
    label: string,
    before: string | boolean,
    after: string | boolean,
    long = false,
  ) {
    if (before === after) return;
    const left = value(before),
      right = value(after);
    changes.push({
      field: key,
      label,
      kind: "changed",
      before: left,
      after: right,
      ...(includeDiff &&
      (long || left.includes("\n") || right.includes("\n") || left.length + right.length > 160)
        ? { diff: lineDiff(left, right) }
        : {}),
    });
  }
  function collection(
    key: "skills" | "pinnedFiles",
    before: string[],
    after: string[],
    label: (v: string) => string = (v) => v,
  ) {
    for (const kind of ["added", "removed"] as const) {
      const items = (kind === "added" ? after : before).filter(
        (item) => !(kind === "added" ? before : after).includes(item),
      );
      if (items.length)
        changes.push({
          field: key,
          label: text.fields[key],
          kind,
          count: items.length,
          before: kind === "removed" ? items.map(label).join("\n") : "",
          after: kind === "added" ? items.map(label).join("\n") : "",
        });
    }
  }
  field("name", text.fields.name, a.identity.name, b.identity.name);
  field("role", text.fields.role, a.identity.role, b.identity.role, true);
  field(
    "description",
    text.fields.description,
    a.identity.description,
    b.identity.description,
    true,
  );
  field(
    "color",
    text.fields.color,
    S.identity.colors[a.identity.color],
    S.identity.colors[b.identity.color],
  );
  field(
    "icon",
    text.fields.icon,
    S.identity.icons[a.identity.icon],
    S.identity.icons[b.identity.icon],
  );
  if (a.identity.cover !== b.identity.cover)
    field("cover", text.fields.cover, coverName(a.identity), coverName(b.identity));
  field(
    "backend",
    text.fields.backend,
    S.backend.names[a.backend.id],
    S.backend.names[b.backend.id],
  );
  field("model", text.fields.model, modelLabel(a.backend), modelLabel(b.backend));
  for (const key of HARNESS_BLOCKS)
    field(`harness.${key}`, S.harness.blocks[key], a.harness[key], b.harness[key], true);
  collection(
    "skills",
    a.skills,
    b.skills,
    (id) => S.skills.names[id as keyof typeof S.skills.names],
  );
  field("memory.enabled", text.fields.memory, a.memory.enabled, b.memory.enabled);
  for (const key of MEMORY_CATEGORIES)
    field(
      `memory.${key}`,
      text.memoryCategory(S.memory.categories[key]),
      a.memory.categories[key],
      b.memory.categories[key],
    );
  field("memory.seed", text.fields.seed, a.memory.seed, b.memory.seed, true);
  for (const key of ["github", "canvas", "files", "web"] as const) {
    field(
      `tools.${key}.enabled`,
      text.toolSetting(S.tools.names[key], text.fields.enabled),
      a.tools[key].enabled,
      b.tools[key].enabled,
    );
  }
  field(
    "tools.github.permission",
    text.toolSetting(S.tools.names.github, text.fields.permission),
    S.tools.permissions[a.tools.github.permission],
    S.tools.permissions[b.tools.github.permission],
  );
  field(
    "tools.files.directory",
    text.toolSetting(S.tools.names.files, text.fields.directory),
    a.tools.files.directory,
    b.tools.files.directory,
  );
  field(
    "tools.terminal.permission",
    text.toolSetting(S.tools.names.terminal, text.fields.permission),
    S.tools.permissions[a.tools.terminal.permission],
    S.tools.permissions[b.tools.terminal.permission],
  );
  field(
    "tools.terminal.allowedCommands",
    text.fields.commands,
    a.tools.terminal.allowedCommands,
    b.tools.terminal.allowedCommands,
    true,
  );
  const oldTools = new Map(a.tools.custom.map((tool) => [tool.name, tool]));
  const newTools = new Map(b.tools.custom.map((tool) => [tool.name, tool]));
  for (const name of new Set([...oldTools.keys(), ...newTools.keys()])) {
    const before = oldTools.get(name),
      after = newTools.get(name);
    if (versionEqual(before, after)) continue;
    const left = before ? JSON.stringify(before, null, 2) : "",
      right = after ? JSON.stringify(after, null, 2) : "";
    changes.push({
      field: `custom.${name}`,
      label: text.customTool(name),
      kind: !before ? "added" : !after ? "removed" : "changed",
      before: left,
      after: right,
      ...(includeDiff ? { diff: lineDiff(left, right) } : {}),
    });
  }
  collection("pinnedFiles", older.contextFiles, newer.contextFiles);
  const before = older.knowledgeBase?.folder ?? "",
    after = newer.knowledgeBase?.folder ?? "";
  if (before && after) field("knowledgeBase", text.fields.knowledgeBase, before, after);
  else if (before !== after)
    changes.push({
      field: "knowledgeBase",
      label: text.fields.knowledgeBase,
      kind: after ? "added" : "removed",
      before,
      after,
    });
  return changes;
}

export function versionSummary(
  changes: VersionChange[],
  version?: Pick<AgentVersion, "reason" | "restoredFrom">,
  first = false,
): string {
  if (version?.reason === "before") return text.beforeHistory;
  if (version?.reason === "restore" && version.restoredFrom)
    return text.restoredFrom(text.date(version.restoredFrom));
  if (first) return text.first;
  if (!changes.length) return text.unchanged;
  const phrases = changes.map((change) =>
    text.change[change.kind](
      change.count
        ? text.items[change.field as "skills" | "pinnedFiles"](change.count)
        : change.label,
    ),
  );
  let count = Math.min(3, phrases.length);
  const summary = () =>
    phrases.slice(0, count).join(". ") +
    (count < phrases.length ? text.more(phrases.length - count) : ".");
  while (count > 1 && summary().length > 80) count--;
  const result = summary();
  if (result.length <= 80) return result;
  const suffix = count < phrases.length ? text.more(phrases.length - count) : ".";
  return text.truncate(phrases[0].slice(0, 77 - suffix.length).trimEnd()) + suffix;
}
