import { useEffect, useState } from "react";
import { MAX_REPLY_TEXT, type SessionErrorCode } from "../../../src/sessions/session";
import { onSessionEvent } from "../lib/session-store";

export interface SessionTurn {
  running: boolean;
  text: string;
  error?: SessionErrorCode;
  reason?: string;
}
export function useSessionEvents() {
  const [turns, setTurns] = useState<Record<string, SessionTurn>>({});
  useEffect(
    () =>
      onSessionEvent((event) => {
        setTurns((current) => {
          const previous = current[event.sessionId] ?? { running: false, text: "" };
          let next: SessionTurn;
          if (event.type === "started") next = { running: true, text: "" };
          else if (event.type === "message") next = { running: true, text: "" };
          else if (event.type === "delta")
            next = {
              ...previous,
              running: true,
              text: (event.replace ? event.text : previous.text + event.text).slice(
                0,
                MAX_REPLY_TEXT,
              ),
            };
          else if (event.type === "error" && event.code === "busy")
            next = { ...previous, error: event.code };
          else
            next = {
              running: false,
              text: "",
              error: event.type === "error" ? event.code : undefined,
              reason: event.type === "error" ? event.reason : undefined,
            };
          return { ...current, [event.sessionId]: next };
        });
      }),
    [],
  );
  return turns;
}
