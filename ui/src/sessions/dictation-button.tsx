import { Mic } from "lucide-react";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import type { useDictation } from "./use-dictation";

export function DictationButton({ dictation, disabled }: { dictation: ReturnType<typeof useDictation>; disabled: boolean }) {
  const { available, listening, interim, announcement, message, start, stop } = dictation;
  if (!available && !message) return null;
  return <>
    {available && <Button type="button" variant="outline" disabled={disabled} aria-pressed={listening}
      aria-label={listening ? S.sessions.voice.stop : S.sessions.voice.start} onClick={() => listening ? stop() : start()}>
      <Mic aria-hidden="true" />
    </Button>}
    {listening && <div className="flex w-full items-center gap-2 text-sm text-muted-foreground">
      <span className="session-pulse" aria-hidden="true" />
      <span aria-hidden="true">{S.sessions.voice.listening}</span>
      <span className="min-w-0 break-words">{interim}</span>
    </div>}
    <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>
    <p role="status" aria-live="polite" className={message ? "w-full text-sm text-muted-foreground" : "sr-only"}>{message}</p>
  </>;
}
