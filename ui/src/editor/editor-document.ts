import type { EditorRead } from "../../../src/projects/editor";
import { writeEditorFile } from "../lib/editor-store";

export type SaveStatus = "saved" | "saving" | "error" | "conflict";
type Snapshot = { content: string; status: SaveStatus; dirty: boolean };
// Failed drafts survive a pane unmount for the lifetime of this window. Saved text is not cached.
const drafts = new Map<string, EditorDocument>();
export const documentKey = (projectId: string, root: string, path: string) => JSON.stringify([projectId, root, path]);
export const pendingDocument = (key: string) => drafts.get(key);

export class EditorDocument {
  private state: Snapshot;
  private saved: string;
  private version: string;
  private timer?: ReturnType<typeof setTimeout>;
  private writing?: Promise<boolean>;
  private listeners = new Set<() => void>();
  unavailable = false;

  constructor(private readonly key: string, private readonly projectId: string, readonly path: string,
    result: Extract<EditorRead, { kind: "text" }>) {
    this.saved = result.content; this.version = result.version;
    this.state = { content: result.content, status: "saved", dirty: false };
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(content: string, status: SaveStatus) {
    this.state = { content, status, dirty: content !== this.saved };
    if (this.state.dirty) drafts.set(this.key, this);
    else if (drafts.get(this.key) === this) drafts.delete(this.key);
    this.listeners.forEach((listener) => listener());
  }
  edit = (content: string) => {
    clearTimeout(this.timer);
    const paused = this.state.status === "error" || this.state.status === "conflict";
    this.update(content, paused ? this.state.status : content === this.saved && !this.writing ? "saved" : "saving");
    if (!paused) this.timer = setTimeout(() => { void this.flush(); }, 500);
  };
  flush = (): Promise<boolean> => {
    clearTimeout(this.timer);
    if (this.writing) return this.writing;
    if (this.state.status === "error" || this.state.status === "conflict") return Promise.resolve(false);
    return this.save(false);
  };
  retry = (force = false): Promise<boolean> => {
    clearTimeout(this.timer);
    if (this.writing) return this.writing;
    return this.save(force);
  };
  private save(force: boolean): Promise<boolean> {
    const run = async () => {
      while (this.state.dirty || force) {
        const content = this.state.content;
        this.update(content, "saving");
        try {
          const result = await writeEditorFile(this.projectId, this.path, content, this.version, force);
          if ("kind" in result) { this.unavailable = true; this.update(this.state.content, "error"); return false; }
          if ("conflict" in result) { this.update(this.state.content, "conflict"); return false; }
          this.version = result.version; this.saved = content; force = false;
          this.update(this.state.content, this.state.content === content ? "saved" : "saving");
        } catch { this.update(this.state.content, "error"); return false; }
      }
      this.update(this.state.content, "saved");
      return true;
    };
    const operation = run().finally(() => { this.writing = undefined; });
    this.writing = operation;
    return operation;
  }
  discard() { clearTimeout(this.timer); if (drafts.get(this.key) === this) drafts.delete(this.key); }
}
