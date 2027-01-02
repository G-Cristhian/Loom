import { randomUUID } from "node:crypto";
import { S } from "../strings.js";
import { MAX_TOOL_INPUT, type CustomTool } from "./custom-tool.js";
import type { SessionMessage } from "../sessions/session.js";

export interface ToolCall {
  name: string;
  input?: string;
  invalid?: string;
}
function parseCall(body: string): ToolCall {
  const detail = S.tools.custom.details;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { name: S.tools.custom.invalidName, invalid: detail.invalidJson };
  }
  const raw =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  if (typeof raw.tool !== "string")
    return { name: S.tools.custom.invalidName, invalid: detail.invalidTool };
  if (raw.input !== undefined && typeof raw.input !== "string")
    return { name: raw.tool, invalid: detail.invalidInput };
  if (typeof raw.input === "string" && raw.input.length > MAX_TOOL_INPUT)
    return { name: raw.tool, invalid: detail.inputLimit };
  return { name: raw.tool, ...(raw.input === undefined ? {} : { input: raw.input as string }) };
}

export function parseToolCalls(
  reply: string,
  enabled: boolean,
): { text: string; calls: ToolCall[] } {
  if (!enabled) return { text: reply, calls: [] };
  const calls: ToolCall[] = [];
  let fence:
    { character: string; length: number; tool: boolean; start: number; body: number } | undefined;
  let kept = "";
  let cursor = 0;
  for (const match of reply.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!match[0]) continue;
    const line = match[0].replace(/\r?\n?$/, "");
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
        fence = {
          character: open[1][0],
          length: open[1].length,
          tool: open[2].trim() === "loom-tool",
          start: match.index,
          body: match.index + match[0].length,
        };
      }
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (!close || close[1][0] !== fence.character || close[1].length < fence.length) continue;
      if (fence.tool) {
        calls.push(parseCall(reply.slice(fence.body, match.index)));
        kept += reply.slice(cursor, fence.start);
        cursor = match.index + match[0].length;
      }
      fence = undefined;
    }
  }
  return { text: calls.length ? (kept + reply.slice(cursor)).trim() : reply, calls };
}

export function toolsPrompt(tools: readonly CustomTool[], enabled: boolean): string {
  if (!enabled || !tools.length) return "";
  const s = S.tools.custom.prompt;
  return (
    `\n\n# ${s.heading}\n${s.intro}\n\n${s.format}\n\n` +
    tools
      .map((tool) =>
        s.entry(tool.name, tool.type, JSON.stringify(tool.description.trim()), s.input[tool.type]),
      )
      .join("\n")
  );
}

export function toolResults(
  messages: Extract<SessionMessage, { role: "tool" }>[],
  atLimit: boolean,
): string {
  const s = S.tools.custom.results;
  const nonce = randomUUID();
  return (
    `${s.heading}\n${s.markers(nonce)}\n\n` +
    messages
      .map(({ tool, text }) => s.entry(tool.name, tool.status, tool.detail ?? "", text, nonce))
      .join("\n\n") +
    `\n\n${atLimit ? s.limit : s.continue}`
  );
}
