import type { ProjectInput, SavedProject } from "../../../src/projects/project.js";
import { request } from "./bridge-request";

export function listProjects(): Promise<SavedProject[]> {
  return request(() => window.loom.projects.list());
}

export function createProject(input: ProjectInput): Promise<SavedProject> {
  return request(() => window.loom.projects.create(input));
}

export function updateProject(id: string, input: ProjectInput): Promise<SavedProject> {
  return request(() => window.loom.projects.update(id, input));
}

export function deleteProject(id: string): Promise<void> {
  return request(() => window.loom.projects.delete(id));
}

export function setProjectAgents(id: string, agentIds: string[]): Promise<SavedProject> {
  return request(() => window.loom.projects.setAgents(id, agentIds));
}

export function addContextFiles(id: string): Promise<SavedProject> {
  return request(() => window.loom.projects.addContextFiles(id));
}

export function removeContextFile(id: string, path: string): Promise<SavedProject> {
  return request(() => window.loom.projects.removeContextFile(id, path));
}
