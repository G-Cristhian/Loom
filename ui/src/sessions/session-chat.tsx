import { memo, useEffect, useRef, useState } from "react";
import { S } from "../../../src/strings";
import { MAX_MESSAGE_TEXT, sessionAtLimit, type Session, type SessionErrorCode, type SessionMessage } from "../../../src/sessions/session";
import type { SavedAgent } from "../../../src/agents/agent";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { Textarea } from "../components/ui/textarea";
import { AgentLabel, Hint } from "../shared";
import { agentPath } from "../lib/hash-router";
import type { SessionTurn } from "./use-session-events";

export function SessionError({ code, agentId }: { code: SessionErrorCode; agentId: string }) {
  return <div><Hint error>{S.sessions.errors[code]}</Hint>
    {(code === "notInstalled" || code === "notConnected") && <a className="underline" href={agentPath(agentId, true)}>{S.sessions.backend}</a>}
  </div>;
}
export function Composer({ disabled, canSend = true, onSend, value, onChange }: {
  disabled: boolean; canSend?: boolean; onSend: (text: string) => Promise<boolean>;
  value?: string; onChange?: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const text = value ?? draft;
  function setText(next: string) { if (value === undefined) setDraft(next); onChange?.(next); }
  async function send() {
    if (disabled || !canSend || !text.trim()) return;
    if (await onSend(text)) setText("");
  }
  return <form className="session-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
    <Textarea aria-label={S.sessions.message} placeholder={S.sessions.placeholder} maxLength={MAX_MESSAGE_TEXT}
      disabled={disabled} value={text} onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
      }} />
    <Button type="submit" disabled={disabled || !canSend || !text.trim()}>{S.sessions.send}</Button>
  </form>;
}
const Reply = memo(function Reply({ message, name }: { message: SessionMessage; name: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { if (copied) { const timer = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(timer); } }, [copied]);
  return <article className="session-reply">
    <strong>{name}</strong><p className="profile-text">{message.text}</p>
    {message.failed && <Hint>{S.sessions.incomplete}</Hint>}
    <Button size="sm" variant="ghost" onClick={async () => {
      try { await navigator.clipboard.writeText(message.text); setCopied(true); setFailed(false); }
      catch { setFailed(true); }
    }}>{copied ? S.sessions.copied : S.sessions.copy}</Button>
    {failed && <Hint error>{S.sessions.copyError}</Hint>}
  </article>;
});
const Message = memo(function Message({ message, name }: { message: SessionMessage; name: string }) {
  if (message.role === "notice") return <p className="text-muted-foreground text-sm truncate" title={message.text}>{message.text}</p>;
  return message.role === "user" ? <p className="session-user profile-text">{message.text}</p> : <Reply message={message} name={name} />;
});
export function SessionChat({ session, agent, agentsReady, turn, sending, onSend, error }: {
  session: Session; agent?: SavedAgent; agentsReady: boolean; turn?: SessionTurn; sending: boolean;
  onSend: (text: string) => Promise<boolean>; error: boolean;
}) {
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const streaming = turn?.text;
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [session.messages, streaming, turn?.running]);
  const atLimit = sessionAtLimit(session);
  return <div className="session-chat">
    <header className="session-header"><h1>{session.title}</h1>
      <Badge className="gap-2">{agent ? <AgentLabel agent={{ ...agent, identity: { ...agent.identity, name: session.agentName } }} /> : session.agentName}</Badge>
    </header>
    <div ref={feed} className="session-feed" role="log" aria-label={S.sessions.feed} onScroll={() => {
      const element = feed.current!;
      follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
    }}>
      {session.messages.map((message) => <Message key={message.id} message={message} name={session.agentName} />)}
      {turn?.running && <article className="session-reply"><strong>{session.agentName}</strong>
        <p className="profile-text">{streaming}<span className="session-pulse" role="status" aria-label={S.sessions.running} /></p>
      </article>}
    </div>
    <div className="session-footer">
      {agentsReady && !agent && <Hint>{S.sessions.deletedAgent}</Hint>}
      {atLimit && <Hint>{S.sessions.limit}</Hint>}
      {turn?.error && <SessionError code={turn.error} agentId={session.agentId} />}
      {error && <Hint error>{S.sessions.errors.failed}</Hint>}
      <Composer disabled={!agent || !agentsReady || !!turn?.running || sending || atLimit} onSend={onSend} />
    </div>
  </div>;
}
