import type { IpcMain, WebContents } from "electron";
import type { TeamFileStore } from "./team-files.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";
import { isSessionBackend, sessionText } from "./sessions/session.js";

export function registerTeamHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<TeamFileStore, "list" | "create" | "update" | "delete">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("teams:list", 0, () => store.list());
  handle("teams:create", 1, (input) => store.create(input));
  handle("teams:update", 2, (id, input) => store.update(id, input));
  handle("teams:delete", 1, (id) => store.delete(id));
}

/** Resolve saved members on the main side so a browser cannot supply helper permissions. */
export function registerTeamRunHandler(
  ipcMain: Pick<IpcMain, "handle">, contents: WebContents,
  teams: Pick<TeamFileStore, "list">,
  agents: Pick<import("./agent-files.js").AgentFileStore, "list">,
  runner: Pick<ReturnType<typeof import("./session-runner.js").createSessionRunner>, "send">,
  broadcast: (channel: string, payload: unknown) => void,
): void {
  storageHandler(ipcMain, contents)("teams:start", 3, async (id, text, projectId) => {
    sessionText(text);
    const team = (await teams.list()).find((item) => item.id === id);
    if (!team) throw new StorageError("invalid");
    const agentsList = await agents.list();
    const available = agentsList.filter((agent) => !agent.imported && isSessionBackend(agent.backend.id) && team.members.some((member) => member.agentSlug === agent.id));
    const ordered = team.members.map((member) => available.find((agent) => agent.id === member.agentSlug)).filter((agent) => agent !== undefined);
    const lead = ordered.find((agent) => agent.id === team.leadAgentId) ?? ordered[0];
    if (!lead) throw new StorageError("invalid");
    const missing = team.members.filter((member) => !available.some((agent) => agent.id === member.agentSlug));
    const notices = missing.map((member) => S.teams.missing(agentsList.find((agent) => agent.id === member.agentSlug)?.identity.name ?? member.agentSlug));
    const teammates = ordered.filter((agent) => agent.id !== lead.id).map((agent) => agent.id);
    if (!teammates.length) notices.push(S.teams.alone);
    return runner.send(null, { agentId: lead.id, text, ...(projectId ? { projectId } : {}) }, (event) => broadcast("sessions:event", event), { tools: true, teamAgentIds: teammates, teamNotices: notices });
  });
}
