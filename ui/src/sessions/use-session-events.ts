import { useEffect, useState } from "react";
import { MAX_REPLY_TEXT, type SessionErrorCode } from "../../../src/sessions/session";

export interface SessionTurn { running: boolean; text: string; lastText: string; revision: number; error?: SessionErrorCode }
export function useSessionEvents() {
  const [turns, setTurns] = useState<Record<string, SessionTurn>>({});
  useEffect(() => window.loom.sessions.onEvent((event) => {
    setTurns((current) => {
      const previous = current[event.sessionId] ?? { running: false, text: "", lastText: "", revision: 0 };
      let next: SessionTurn;
      if (event.type === "started") next = { running: true, text: "", lastText: "", revision: previous.revision + 1 };
      else if (event.type === "delta") next = { ...previous, running: true,
        text: (previous.text + event.text).slice(0, MAX_REPLY_TEXT), lastText: event.text };
      else if (event.type === "error" && event.code === "busy") next = { ...previous, error: event.code };
      else next = { ...previous, running: false, text: "", lastText: "", revision: previous.revision + 1, error: event.type === "error" ? event.code : undefined };
      return { ...current, [event.sessionId]: next };
    });
  }), []);
  return turns;
}
