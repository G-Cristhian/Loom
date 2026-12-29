import { isItemType } from "../item-types.js";
import { PROJECT_FIELDS } from "../projects/project.js";
import { StorageError } from "../storage-result.js";
import { fieldText, object, savedDates, validSlugId } from "../text-validation.js";
import { MAX_TEAM_MEMBERS, type Team } from "./team.js";

export function normalizeTeam(input: unknown): Omit<Team, "createdAt" | "updatedAt"> {
  const value = object(input);
  if (Object.keys(value).some((key) => !["name", "type", "description", "members", "leadAgentId"].includes(key))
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
  if (value.leadAgentId !== undefined && (!validSlugId(value.leadAgentId) || !seen.has(value.leadAgentId))) throw new StorageError("invalid");
  return {
    ...(value.leadAgentId === undefined ? {} : { leadAgentId: value.leadAgentId as string }),
    name: fieldText(value.name, PROJECT_FIELDS.name), type: value.type,
    description: fieldText(value.description === undefined ? "" : value.description, PROJECT_FIELDS.description), members,
  };
}

export function normalizeSavedTeam(raw: unknown): Team {
  const { name, type, description, members, leadAgentId } = object(raw);
  return { ...normalizeTeam({ name, type, description, members, ...(leadAgentId === undefined ? {} : { leadAgentId }) }), ...savedDates(raw) };
}
