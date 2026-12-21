import type { Agent } from "./agent.js";
import { MEMORY_CATEGORIES } from "./agent-data.js";
import { S } from "../strings.js";

export const MAX_AGENT_MEMORY = 50_000;
export const NOTHING_NEW = "NOTHING_NEW";
export interface AgentMemory { text: string; overLimit: boolean }
export interface MemoryUpdateResult { outcome: "updated" | "nothing" | "full" }

export function memoryTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function nothingNew(reply: string): boolean {
  const text = reply.trim();
  if (!text) return true;
  const plain = text.replace(/\.$/, "").trim();
  const wrapped = /^(`+)([\s\S]*?)\1$/.exec(plain);
  const unwrapped = wrapped ? wrapped[2].trim().replace(/\.$/, "") : plain;
  return unwrapped.toUpperCase() === NOTHING_NEW;
}

export function memoryBlock(enabled: boolean, text: string): string {
  return enabled && text.trim() ? `# ${S.memory.heading}\n${S.memory.intro}\n\n${text}\n\n` : "";
}

export function memoryRequest(categories: Agent["memory"]["categories"]): string {
  const selected = MEMORY_CATEGORIES.filter((key) => categories[key]);
  return S.memory.request((selected.length ? selected : MEMORY_CATEGORIES).map((key) => S.memory.categories[key]).join(", "), NOTHING_NEW);
}

export function memoryEntry(reply: string, date: Date): string {
  return `## ${memoryTimestamp(date)}\n\n${reply.trim()}\n`;
}

export function appendMemoryText(current: string, entry: string): string {
  return current + (current ? "\n\n" : "") + entry;
}
