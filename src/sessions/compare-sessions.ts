import type { Session } from "./session.js";
import { lineDiff, type LineDiff } from "./line-diff.js";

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
  return Array.from({ length: Math.max(left.length, right.length) }, (_, index) => ({
    left: left[index], right: right[index], diff: lineDiff(left[index]?.response ?? "", right[index]?.response ?? ""),
  }));
}
