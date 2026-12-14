import { isItemType } from "../item-types.js";
import { PROJECT_FIELDS } from "../projects/project.js";
import { StorageError } from "../storage-result.js";
import { canonicalDate, fieldText, normalizeCreatedAt, object, validSlugId } from "../text-validation.js";
import { MAX_TEAM_MEMBERS, type Team } from "./team.js";

export function normalizeTeam(input: unknown): Omit<Team, "createdAt" | "updatedAt"> {
  const value = object(input);
  if (Object.keys(value).some((key) => !["name", "type", "description", "members"].includes(key))
    || !isItemType(value.type) || !Array.isArray(value.members) || value.members.length > MAX_TEAM_MEMBERS) {
    throw new StorageError("invalid");
  }
  const seen = new Set<string>();
  const members = Array.from(value.members, (raw) => {
    const member = object(raw);
    if (Object.keys(member).some((key) => !["agentSlug", "roleLabel"].includes(key))
      || !validSlugId(member.agentSlug) || seen.has(member.agentSlug)) throw new StorageError("invalid");
    seen.add(member.agentSlug);
    return { agentSlug: member.agentSlug, roleLabel: fieldText(member.roleLabel, { kind: "text", maxLength: 100, required: true }) };
  });
  return {
    name: fieldText(value.name, PROJECT_FIELDS.name), type: value.type,
    description: fieldText(value.description === undefined ? "" : value.description, PROJECT_FIELDS.description), members,
  };
}

export function normalizeSavedTeam(raw: unknown): Team {
  const { createdAt, updatedAt: rawUpdatedAt, ...input } = object(raw);
  const updatedAt = canonicalDate(rawUpdatedAt);
  return { ...normalizeTeam(input), createdAt: normalizeCreatedAt(createdAt), ...(updatedAt === undefined ? {} : { updatedAt }) };
}
