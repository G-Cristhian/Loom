import type { IpcMain, WebContents } from "electron";
import type { TeamFileStore } from "./team-files.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";
import { sessionText } from "./sessions/session.js";
import { runnableMembers, teamLead } from "./teams/team-lead.js";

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
    const runnable = runnableMembers(team, agentsList);
    const lead = teamLead(team, runnable);
    if (!lead) throw new StorageError("invalid");
    const missing = team.members.filter((member) => !runnable.includes(member));
    const notices = missing.map((member) => S.teams.missing(agentsList.find((agent) => agent.id === member.agentSlug)?.identity.name ?? member.agentSlug));
    const teammates = runnable.filter((member) => member !== lead).map((member) => member.agentSlug);
    if (!teammates.length) notices.push(S.teams.alone);
    return runner.send(null, { agentId: lead.agentSlug, text, ...(projectId ? { projectId } : {}) }, (event) => broadcast("sessions:event", event), { tools: true, teamAgentIds: teammates, teamNotices: notices });
  });
}
