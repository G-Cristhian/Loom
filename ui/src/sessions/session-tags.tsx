import { useEffect, useId, useRef, useState } from "react";
import type { Session, SessionSummary } from "../../../src/sessions/session";
import {
  MAX_SESSION_TAGS,
  normalizeSessionTag,
  SessionTagError,
  tagKey,
} from "../../../src/sessions/session-tags";
import { S } from "../../../src/strings";
import { Badge } from "../components/ui/badge";
import { Input } from "../components/ui/input";
import { request, requestError } from "../lib/bridge-request";

function suggestions(session: Session, sessions: SessionSummary[], tags: string[]): string[] {
  const used = new Set(tags.map(tagKey));
  const counts = new Map<string, { name: string; count: number }>();
  for (const item of sessions) {
    if (
      item.id === session.id ||
      !(
        item.agentId === session.agentId ||
        (session.projectId && item.projectId === session.projectId)
      )
    )
      continue;
    for (const tag of item.tags ?? []) {
      const key = tagKey(tag);
      if (used.has(key)) continue;
      const current = counts.get(key);
      if (current) current.count++;
      else counts.set(key, { name: tag, count: 1 });
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || tagKey(a.name).localeCompare(tagKey(b.name)))
    .slice(0, 20)
    .map((item) => item.name);
}

export function SessionTags({
  session,
  sessions,
  onSaved,
}: {
  session: Session;
  sessions: SessionSummary[];
  onSaved?: (saved: Session) => void;
}) {
  const [tags, setTags] = useState(session.tags ?? []);
  const [text, setText] = useState("");
  const [status, setStatus] = useState({ text: "", key: 0 });
  function announce(text: string) {
    setStatus((previous) => ({ text, key: previous.key + 1 }));
  }
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    if (!pending.current) setTags(session.tags ?? []);
  }, [session.tags]);

  async function save(next: string[], adding: boolean) {
    if (pending.current) return;
    pending.current = true;
    const previous = tags;
    setSaving(true);
    announce("");
    setTags(next);
    input.current?.focus();
    try {
      const saved = await request(() => window.loom.sessions.setTags(session.id, next));
      setTags(saved.tags ?? []);
      if (adding) setText("");
      announce(adding ? S.sessions.tags.added : S.sessions.tags.removed);
      onSaved?.(saved);
    } catch (error) {
      setTags(previous);
      announce(requestError(error, S.sessions.tags.saveError));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  function add() {
    if (pending.current) return;
    try {
      const tag = normalizeSessionTag(text);
      if (tags.some((current) => tagKey(current) === tagKey(tag))) {
        announce(S.sessions.tags.duplicate);
        return;
      }
      if (tags.length >= MAX_SESSION_TAGS) {
        announce(S.sessions.tags.limit);
        return;
      }
      void save([...tags, tag], true);
    } catch (error) {
      if (error instanceof SessionTagError) announce(S.sessions.tags[error.reason]);
    }
  }
  return (
    <div className="flex flex-col gap-2 border-b px-6 py-3">
      <div className="flex flex-wrap gap-1">
        {tags.map((tag) => (
          <Badge key={tag} className="gap-1 break-all">
            {tag}
            <button
              type="button"
              className="rounded-full px-1 focus-visible:outline-2"
              disabled={saving}
              aria-label={S.sessions.tags.remove(tag)}
              onClick={() =>
                void save(
                  tags.filter((current) => current !== tag),
                  false,
                )
              }
            >
              {S.sessions.tags.removeSymbol}
            </button>
          </Badge>
        ))}
      </div>
      <label htmlFor={id} className="text-sm">
        {S.sessions.tags.add}
      </label>
      <Input
        ref={input}
        id={id}
        list={`${id}-suggestions`}
        placeholder={S.sessions.tags.placeholder}
        className="max-w-xs"
        value={text}
        readOnly={saving}
        aria-describedby={`${id}-status`}
        onChange={(event) => {
          setText(event.target.value);
          announce("");
        }}
        onKeyDown={(event) => {
          if (!event.nativeEvent.isComposing && (event.key === "Enter" || event.key === ",")) {
            event.preventDefault();
            add();
          }
        }}
      />
      <datalist id={`${id}-suggestions`}>
        {suggestions(session, sessions, tags).map((tag) => (
          <option key={tagKey(tag)} value={tag} />
        ))}
      </datalist>
      <p
        id={`${id}-status`}
        role="status"
        aria-live="polite"
        className="text-sm text-muted-foreground"
      >
        <span key={status.key}>{status.text}</span>
      </p>
    </div>
  );
}
