import type { Agent } from "./agent.js";
import { MEMORY_CATEGORIES } from "./agent-data.js";
import { escapeHarnessBody } from "./harness-config.js";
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

// Leave room below Linux's 131,072-byte single-argument limit and Windows'
// 32,767-character command line limit for other arguments and quoting.
export const MEMORY_PROMPT_BYTES = 100_000;
export const MEMORY_PROMPT_WINDOWS_CHARS = 24_000;

export function promptLimit(platform: string): number {
  return platform === "win32" ? MEMORY_PROMPT_WINDOWS_CHARS : MEMORY_PROMPT_BYTES;
}

export function memoryBlock(text: string): string {
  const escaped = escapeHarnessBody(text).replace(/^(\\*)<\/memory>(\r?)$/gm, "\\$1</memory>$2");
  return text.trim() ? `<memory>\n# ${S.memory.heading}\n${S.memory.intro}\n\n${escaped}\n</memory>\n\n` : "";
}

export function promptSize(prompt: string, platform: string, argument = (prompt: string) => prompt): number {
  const value = argument(prompt);
  if (platform === "win32") return value.length;
  // Same UTF-8 size as Buffer.byteLength, without a Node dependency in the renderer.
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

export function fitMemoryPrompt(text: string, base: string, platform: string, argument = (prompt: string) => prompt): { prompt: string; truncated: boolean } {
  const size = (prompt: string) => promptSize(prompt, platform, argument);
  const limit = promptLimit(platform);
  const prompt = memoryBlock(text) + base;
  if (size(prompt) <= limit) return { prompt, truncated: false };
  if (!text.trim() || size(base) >= limit) return { prompt: base, truncated: !!text.trim() };
  // Only start after a newline, so neither a line nor a surrogate pair is split.
  const starts = [...text.matchAll(/\n/g)].map((match) => match.index + 1);
  starts.push(text.length);
  const candidate = (index: number) => memoryBlock(S.memory.leftOut + "\n" + text.slice(starts[index])) + base;
  let low = 0; let high = starts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (size(candidate(middle)) <= limit) high = middle;
    else low = middle + 1;
  }
  return { prompt: low < starts.length ? candidate(low) : base, truncated: true };
}

export function memoryRequest(categories: Agent["memory"]["categories"]): string {
  const selected = MEMORY_CATEGORIES.filter((key) => categories[key]);
  return S.memory.request((selected.length ? selected : MEMORY_CATEGORIES).map((key) => S.memory.categories[key]).join(", "), NOTHING_NEW);
}

export function memoryEntry(reply: string, date: Date): string {
  return `## ${memoryTimestamp(date)}\n\n${reply.trim()}\n`;
}

export function appendMemoryText(current: string, entry: string): string {
  const trimmed = current.trimEnd();
  return trimmed + (trimmed ? "\n\n" : "") + entry;
}
