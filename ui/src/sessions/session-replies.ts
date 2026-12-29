import type { SessionMessage } from "../../../src/sessions/session";

/** Retain live rows until terminal events are merged and older reads have settled. */
export class SessionReplies {
  private entries = new Map<string, { messages: SessionMessage[]; loads: number; ended: boolean }>();
  private entry(id: string) {
    let entry = this.entries.get(id);
    if (!entry) { entry = { messages: [], loads: 0, ended: false }; this.entries.set(id, entry); }
    return entry;
  }
  get(id: string) { return this.entries.get(id)?.messages; }
  add(id: string, message: SessionMessage) {
    const entry = this.entry(id);
    const index = entry.messages.findIndex((row) => row.id === message.id);
    if (index < 0) entry.messages.push(message); else entry.messages[index] = message;
  }
  start(id: string) { const entry = this.entries.get(id); if (entry) entry.ended = false; }
  beginLoad(id: string) { this.entry(id).loads++; }
  endLoad(id: string) {
    const entry = this.entries.get(id);
    if (entry) { entry.loads--; this.release(id); }
  }
  finish(id: string) {
    const entry = this.entries.get(id);
    if (entry) { entry.ended = true; this.release(id); }
  }
  private release(id: string) {
    const entry = this.entries.get(id);
    if (entry && !entry.loads && (entry.ended || !entry.messages.length)) this.entries.delete(id);
  }
}
