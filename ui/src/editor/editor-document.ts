import type { EditorRead } from "../../../src/projects/editor";
import { writeEditorFile } from "../lib/editor-store";

type SaveStatus = "saved" | "saving" | "error" | "conflict" | "notEditable" | "unavailable";
type Snapshot = { content: string; status: SaveStatus; dirty: boolean };
const drafts = new Map<string, EditorDocument>();
export const documentKey = (projectId: string, root: string, path: string) =>
  JSON.stringify([projectId, root, path]);
export function pendingDocument(key: string) {
  const document = drafts.get(key);
  document?.restore();
  return document;
}

export class EditorDocument {
  private state: Snapshot;
  private saved: string;
  private version: string;
  private timer?: ReturnType<typeof setTimeout>;
  private writing?: Promise<boolean>;
  private queuedRetry?: boolean;
  private listeners = new Set<() => void>();
  readonly writable: boolean;

  constructor(
    private readonly key: string,
    private readonly projectId: string,
    readonly path: string,
    result: Extract<EditorRead, { kind: "text" }>,
  ) {
    this.saved = result.content;
    this.version = result.version;
    this.writable = result.writable;
    this.state = { content: result.content, status: "saved", dirty: false };
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(content: string, status: SaveStatus) {
    this.state = { content, status, dirty: content !== this.saved };
    if (this.state.dirty || this.paused) drafts.set(this.key, this);
    else if (drafts.get(this.key) === this) drafts.delete(this.key);
    this.listeners.forEach((listener) => listener());
  }
  restore() {
    if (this.state.status === "unavailable") this.update(this.state.content, "error");
  }
  private get paused() {
    return this.state.status !== "saved" && this.state.status !== "saving";
  }
  edit = (content: string) => {
    if (!this.writable) return;
    clearTimeout(this.timer);
    if (this.paused) {
      this.update(content, this.state.status);
      return;
    }
    if (content === this.saved && !this.writing) {
      this.update(content, "saved");
      return;
    }
    this.update(content, "saving");
    this.timer = setTimeout(() => {
      void this.flush();
    }, 500);
  };
  flush = (): Promise<boolean> => {
    clearTimeout(this.timer);
    if (this.writing) return this.writing;
    if (this.paused) return Promise.resolve(false);
    return this.save(false);
  };
  retry = (force = false): Promise<boolean> => {
    clearTimeout(this.timer);
    if (this.writing) {
      this.queuedRetry = force || this.queuedRetry || false;
      return this.writing;
    }
    return this.save(force);
  };
  private save(force: boolean): Promise<boolean> {
    if (!this.writable) return Promise.resolve(true);
    const run = async () => {
      this.update(this.state.content, "saving");
      while (this.state.dirty || force) {
        const content = this.state.content;
        this.update(content, "saving");
        let saved = false;
        try {
          const result = await writeEditorFile(
            this.projectId,
            this.path,
            content,
            this.version,
            force,
          );
          if ("kind" in result) this.update(this.state.content, result.kind);
          else if ("conflict" in result) this.update(this.state.content, "conflict");
          else {
            this.version = result.version;
            this.saved = content;
            saved = true;
            this.update(this.state.content, this.state.content === content ? "saved" : "saving");
          }
        } catch {
          this.update(this.state.content, "error");
        }
        if (this.queuedRetry !== undefined) {
          force = this.queuedRetry;
          this.queuedRetry = undefined;
        } else {
          if (!saved) return false;
          force = false;
        }
      }
      this.update(this.state.content, "saved");
      return true;
    };
    const operation = run().finally(() => {
      this.writing = undefined;
    });
    this.writing = operation;
    return operation;
  }
  discard() {
    clearTimeout(this.timer);
    if (drafts.get(this.key) === this) drafts.delete(this.key);
  }
}
