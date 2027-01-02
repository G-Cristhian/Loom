import { request } from "./bridge-request";

export const listEditorFiles = (projectId: string, dir: string) =>
  request(() => window.loom.editor.list(projectId, dir));
export const readEditorFile = (projectId: string, path: string) =>
  request(() => window.loom.editor.read(projectId, path));
export const writeEditorFile = (
  projectId: string,
  path: string,
  content: string,
  version: string,
  force = false,
) => request(() => window.loom.editor.write(projectId, path, content, version, force));
