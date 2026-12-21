import { MEMORY_PROMPT_BYTES, MEMORY_PROMPT_WINDOWS_CHARS, promptSize } from "../agents/agent-memory.js";
import { escapeHarnessBody } from "../agents/harness-config.js";
import { S } from "../strings.js";
import { MAX_CONTINUATION_CONTEXT, type Session } from "./session.js";

// Moving a cut past a low surrogate preserves the newest complete code points.
function suffix(text: string, start: number): string {
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? "") && /[\uD800-\uDBFF]/.test(text[start - 1])) start++;
  return text.slice(start);
}

/** A turn includes its prompt and all replies, including replies around tool calls. */
export function continuationContext(session: Session): string {
  const turns: string[] = [];
  for (const message of session.messages) {
    if (message.role === "user") turns.push(`${S.sessions.continue.user}\n${message.text}`);
    else if (message.role === "agent") {
      const reply = `${session.agentName}:${message.failed ? ` ${S.sessions.continue.failed}` : ""}\n${message.text}`;
      if (turns.length) turns[turns.length - 1] += "\n\n" + reply;
      else turns.push(reply);
    }
  }
  const full = turns.join("\n\n");
  if (full.length <= MAX_CONTINUATION_CONTEXT) return full;
  const prefix = S.sessions.continue.leftOut + "\n";
  const budget = MAX_CONTINUATION_CONTEXT - prefix.length;
  let kept = turns.at(-1)!;
  if (kept.length > budget) return prefix + suffix(kept, kept.length - budget);
  for (let index = turns.length - 2; index >= 0; index--) {
    if (turns[index].length + 2 + kept.length > budget) break;
    kept = turns[index] + "\n\n" + kept;
  }
  return prefix + kept;
}

export function continuationBlock(context: string, title: string): string {
  const escaped = escapeHarnessBody(context).replace(/^(\\*)<\/previous-session>(\r?)$/gm, "\\$1</previous-session>$2");
  return `<previous-session>\n${S.sessions.continue.heading(title)}\n${S.sessions.continue.intro}\n\n${escaped}\n</previous-session>\n\n`;
}

/** Count the escaped block and provider wrapper against both its share and the full prompt. */
export function fitContinuationBlock(context: string, title: string, base: string, platform: string,
  argument = (prompt: string) => prompt): string {
  const share = platform === "win32" ? 8_000 : 40_000;
  const limit = platform === "win32" ? MEMORY_PROMPT_WINDOWS_CHARS : MEMORY_PROMPT_BYTES;
  const fits = (block: string) => promptSize(block, platform, argument) <= share
    && promptSize(block + base, platform, argument) <= limit;
  const full = continuationBlock(context, title);
  if (fits(full)) return full;
  const prefix = S.sessions.continue.leftOut + "\n";
  const text = context.startsWith(prefix) ? context.slice(prefix.length) : context;
  const candidate = (start: number) => continuationBlock(prefix + suffix(text, start), title);
  // An oversized harness already exhausts the budget, as with memory fitting.
  if (!fits(candidate(text.length))) return "";
  let low = 0; let high = text.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (fits(candidate(middle))) high = middle;
    else low = middle + 1;
  }
  return candidate(low);
}
