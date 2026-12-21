import type { Session } from "./session.js";
import { lineDiff, type LineDiff } from "./line-diff.js";

export const MAX_COMPARE_CELLS = 20_000_000;
export const MAX_COMPARE_ROWS = 20_000;

export interface ComparedTurn { prompt: string; response: string; failed: boolean }
export interface TurnPair { left?: ComparedTurn; right?: ComparedTurn; diff: LineDiff }

function turns(session: Session): ComparedTurn[] {
  const result: ComparedTurn[] = [];
  let current: ComparedTurn | undefined;
  let replies: string[] = [];
  for (const message of session.messages) {
    if (message.role === "user") {
      if (current) current.response = replies.join("\n\n");
      current = { prompt: message.text, response: "", failed: false };
      result.push(current); replies = [];
    } else if (message.role === "agent" && current) {
      replies.push(message.text);
      current.failed ||= message.failed === true;
    }
  }
  if (current) current.response = replies.join("\n\n");
  return result;
}

/** Pair user-led turns by position, retaining all following agent replies. */
export function compareSessions(a: Session, b: Session): TurnPair[] {
  const left = turns(a), right = turns(b);
  let cells = 0, rows = 0, exhausted = false;
  return Array.from({ length: Math.max(left.length, right.length) }, (_, index) => {
    const pair: TurnPair = { left: left[index], right: right[index], diff: { tooLarge: true } };
    if (exhausted) return pair;
    const a = pair.left?.response ?? "", b = pair.right?.response ?? "";
    const leftLines = lineCount(a), rightLines = lineCount(b);
    // Count the LCS recurrence cells, matching lineDiff's per-response budget.
    const nextCells = leftLines * rightLines;
    // Even with every replacement paired, at least this many rows are needed.
    if (cells + nextCells > MAX_COMPARE_CELLS || rows + Math.max(leftLines, rightLines) > MAX_COMPARE_ROWS) {
      exhausted = true;
      return pair;
    }
    const diff = lineDiff(a, b);
    if (Array.isArray(diff)) {
      cells += nextCells;
      if (rows + diff.length > MAX_COMPARE_ROWS) {
        exhausted = true;
        return pair;
      }
      rows += diff.length;
    }
    pair.diff = diff;
    return pair;
  });
}

function lineCount(text: string): number {
  if (!text) return 0;
  let count = 1;
  // CRLF and LF have the same count; retain the final empty line after a newline.
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) count++;
  return count;
}
