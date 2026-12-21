import fs from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute } from "node:path";
import type { AgentFileStore } from "./agent-files.js";
import type { ProjectFileStore } from "./project-files.js";
import { withFileTimeout } from "./context-file-reader.js";

export { RUN_TIMEOUT_MS } from "./turn-timeouts.js";
export type ResourceFailure = "agentUnavailable" | "agentDeleted" | "projectUnavailable" | "projectUnreachable" | "projectDeleted" | "importedReviewRequired";

export async function checkRunResources(
  input: { agentId: string; projectId?: string },
  agents: Pick<AgentFileStore, "get">,
  projects: Pick<ProjectFileStore, "get">,
): Promise<ResourceFailure | undefined> {
  let agent;
  try { agent = await agents.get(input.agentId); }
  catch { return "agentUnavailable"; }
  if (!agent) return "agentDeleted";
  if (agent.imported) return "importedReviewRequired";
  if (input.projectId) {
    let project;
    try {
      project = await withFileTimeout(async (signal) => {
        const project = await projects.get(input.projectId);
        signal.throwIfAborted();
        if (project?.localPath) {
          if (!isAbsolute(project.localPath) || !(await fs.stat(project.localPath)).isDirectory()) throw new Error();
          signal.throwIfAborted();
          await fs.access(project.localPath, constants.R_OK | constants.X_OK);
        }
        return project;
      });
    } catch (error) {
      return error instanceof Error && error.name === "AbortError" ? "projectUnreachable" : "projectUnavailable";
    }
    if (!project) return "projectDeleted";
  }
}
