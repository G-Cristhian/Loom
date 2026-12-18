import fs from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ProjectFileStore } from "./project-files.js";
import type { SavedSchedule, ScheduleRun } from "./schedules/schedule.js";
import { outputFilePath } from "./schedules/schedule-validation.js";
import { sameIdentity, walk } from "./project-path.js";
import { withFileTimeout } from "./context-file-reader.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";

export interface ScheduleNotification { scheduleId: string; title: string; body: string }
export type ScheduleReply = { finishedAt: string; response: string };

export function notificationBody(run: Pick<ScheduleRun, "status" | "response" | "error">): string {
  const text = run.status === "ran" ? run.response?.split(/\r\n|[\r\n]/).find((line) => line.trim()) ?? "" : run.error ?? "";
  const points = Array.from(text.replace(/\s+/g, " ").trim());
  return points.length > 100 ? points.slice(0, 97).join("") + "..." : points.join("");
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const inside = (root: string, target: string) => {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
};

export function createScheduleOutput(dataFolder: string, projects: Pick<ProjectFileStore, "get">) {
  const queues = new Map<string, Promise<void>>();
  return (schedule: SavedSchedule, reply: ScheduleReply): Promise<void> => withFileTimeout(async (signal) => {
    const path = outputFilePath(schedule.output?.file);
    const project = schedule.projectId ? await projects.get(schedule.projectId) : undefined;
    signal.throwIfAborted();
    if (!project?.localPath || !isAbsolute(project.localPath)) throw new StorageError("invalid");
    const root = await fs.realpath(project.localPath);
    const dataRoot = await fs.realpath(dataFolder);
    signal.throwIfAborted();
    const target = join(root, path);
    if (inside(dataRoot, target)) throw new StorageError("invalid");
    const previous = queues.get(target) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      signal.throwIfAborted();
      const parts = path.split("/");
      let parentPath = "";
      let parent = await walk(root, parentPath, true);
      for (const part of parts.slice(0, -1)) {
        const next = parentPath ? `${parentPath}/${part}` : part;
        signal.throwIfAborted();
        try { await walk(root, next, true); }
        catch (error) {
          if (!missing(error)) throw error;
          const checked = await walk(root, parentPath, true);
          signal.throwIfAborted();
          if (!sameIdentity(parent.info, checked.info)) throw new StorageError("invalid");
          // Never use recursive mkdir: every new component is checked before continuing.
          await fs.mkdir(join(root, next)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
        }
        parent = await walk(root, next, true);
        parentPath = next;
      }
      signal.throwIfAborted();
      const checked = await walk(root, path).catch((error) => { if (!missing(error)) throw error; return undefined; });
      const checkedParent = await walk(root, parentPath, true);
      signal.throwIfAborted();
      if (!sameIdentity(parent.info, checkedParent.info)) throw new StorageError("invalid");
      const file = await fs.open(target, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      let closing: Promise<void> | undefined;
      const close = () => { closing ??= file.close(); void closing.catch(() => {}); };
      signal.addEventListener("abort", close, { once: true });
      try {
        signal.throwIfAborted();
        const opened = await file.stat();
        const latest = await walk(root, path);
        signal.throwIfAborted();
        if (!opened.isFile() || !sameIdentity(opened, latest.info) || !sameIdentity(parent.info, latest.parent)
          || (checked && !sameIdentity(opened, checked.info))) throw new StorageError("invalid");
        // Like the editor, Node's path APIs leave a small ancestor replacement window.
        await file.writeFile((opened.size ? "\n" : "") + S.schedules.output.entry(reply.finishedAt, schedule.name, reply.response), { encoding: "utf8", signal });
        signal.throwIfAborted();
      } finally {
        signal.removeEventListener("abort", close);
        close();
        await closing;
      }
    });
    queues.set(target, operation);
    try { await operation; }
    finally { if (queues.get(target) === operation) queues.delete(target); }
  });
}
