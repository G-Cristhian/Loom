import { Tabs, TabsList, TabsTrigger } from "../components/ui/tabs";
import { lazy, memo, Suspense, useEffect, useId, useRef, useState } from "react";
import { Folder } from "lucide-react";
import { hasToolType } from "../../../src/tools/custom-tool";
import { S } from "../../../src/strings";
import {
  MAX_MESSAGE_TEXT,
  sessionAtLimit,
  type Session,
  type SessionErrorCode,
  type SessionMessage,
} from "../../../src/sessions/session";
import { sessionErrors } from "../../../src/agents/import-review";
import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { Textarea } from "../components/ui/textarea";
import { AgentLabel, Hint, RetryHint } from "../shared";
import { agentPath, projectPath, sessionPath } from "../lib/hash-router";
import { request } from "../lib/bridge-request";
import { GEMINI_INSTALL_URL } from "../../../src/gemini-bridge";
import type { SessionTurn } from "./use-session-events";
import { useGeminiConnection } from "./use-gemini-connection";
import { getSession, updateMemory } from "../lib/session-store";
import { StorageError } from "../../../src/storage-result";
import { SessionShareControl } from "./session-share-control";
import { SessionExportControl } from "./session-export-control";
import { SessionOrigin } from "./session-origin";
import { SessionTags } from "./session-tags";
import type { SessionSummary } from "../../../src/sessions/session";
import { supportsImages } from "../../../src/agents/agent-data";
import type { SessionImageInput } from "../../../src/sessions/session-images";
import { ImageAttachments, MessageImages } from "./image-attachments";
import { useDictation } from "./use-dictation";
import { SessionTraceView } from "./session-trace-view";
import { DictationButton } from "./dictation-button";

const MarkdownReply = lazy(() =>
  import("./markdown-reply").then((module) => ({ default: module.MarkdownReply })),
);
export const STREAMING_MARKDOWN_LIMIT = 20_000;
export const STREAMING_MARKDOWN_INTERVAL_MS = 250;

function FormattedReply({ text }: { text: string }) {
  return (
    <Suspense fallback={<p className="profile-text">{text}</p>}>
      <MarkdownReply text={text} />
    </Suspense>
  );
}

function useStreamingText(text: string, running: boolean) {
  const latest = useRef(text);
  const [visible, setVisible] = useState(text);
  useEffect(() => {
    latest.current = text;
    if (!text) setVisible("");
  }, [text]);
  useEffect(() => {
    if (!running) {
      setVisible("");
      return;
    }
    const timer = setInterval(() => setVisible(latest.current), STREAMING_MARKDOWN_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [running]);
  return visible;
}

export function SessionError({
  code,
  agentId,
  backend,
}: {
  code: SessionErrorCode;
  agentId: string;
  backend?: string;
}) {
  const [installError, setInstallError] = useState(false);
  if (backend === "gemini" && (code === "notInstalled" || code === "notConnected"))
    return (
      <div>
        <Hint error>{S.sessions.gemini[code]}</Hint>
        {code === "notConnected" ? (
          <a className="underline" href="#/settings">
            {S.sessions.gemini.settings}
          </a>
        ) : (
          !window.loom?.isWebBrowser && (
            <a
              className="underline"
              href={GEMINI_INSTALL_URL}
              onClick={(event) => {
                event.preventDefault();
                setInstallError(false);
                void request(() => window.loom.gemini.openInstallGuide()).catch(() =>
                  setInstallError(true),
                );
              }}
            >
              {S.sessions.gemini.install}
            </a>
          )
        )}
        {installError && <Hint error>{S.backend.cli.installError}</Hint>}
      </div>
    );
  return (
    <div>
      <Hint error>{sessionErrors[code]}</Hint>
      {code === "importedReviewRequired" && (
        <a className="underline" href={agentPath(agentId, true)}>
          {S.common.editAgent}
        </a>
      )}
      {(code === "notInstalled" || code === "notConnected") && (
        <a className="underline" href={agentPath(agentId, true)}>
          {S.sessions.backend}
        </a>
      )}
    </div>
  );
}
export function Composer({
  disabled,
  canSend = true,
  onSend,
  onStop,
  value,
  onChange,
  imagesSupported = false,
}: {
  disabled: boolean;
  canSend?: boolean;
  onSend: (text: string, images?: SessionImageInput[]) => Promise<boolean>;
  onStop?: () => void;
  value?: string;
  onChange?: (text: string) => void;
  imagesSupported?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<SessionImageInput[]>([]);
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const hintId = useId();
  const messageField = useRef<HTMLTextAreaElement>(null);
  const blocked = !imagesSupported && images.length > 0;
  const text = value ?? draft;
  function setText(next: string) {
    if (value === undefined) setDraft(next);
    onChange?.(next);
  }
  const dictation = useDictation({
    textarea: messageField,
    text,
    onChange: setText,
    maxLength: MAX_MESSAGE_TEXT,
    disabled: disabled || sending,
  });
  async function send() {
    if (disabled || pending.current || reading || blocked || !canSend || !text.trim()) return;
    dictation.stop(true);
    dictation.clearMessage();
    pending.current = true;
    setSending(true);
    try {
      if (await (images.length ? onSend(text, images) : onSend(text))) {
        setText("");
        setImages([]);
      }
    } finally {
      pending.current = false;
      setSending(false);
    }
  }
  return (
    <form
      className="session-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Textarea
        ref={messageField}
        aria-label={S.sessions.message}
        placeholder={S.sessions.placeholder}
        maxLength={MAX_MESSAGE_TEXT}
        disabled={disabled || sending}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onSelect={dictation.saveSelection}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
      />
      <ImageAttachments
        images={images}
        onChange={setImages}
        supported={imagesSupported}
        disabled={disabled || sending}
        hintId={hintId}
        reading={reading}
        onReading={setReading}
        messageField={messageField}
      >
        <DictationButton dictation={dictation} />
      </ImageAttachments>
      {onStop && (
        <Button type="button" onClick={onStop}>
          {S.sessions.stop}
        </Button>
      )}
      <Button
        type="submit"
        disabled={disabled || sending || reading || blocked || !canSend || !text.trim()}
        aria-describedby={blocked ? hintId : undefined}
      >
        {S.sessions.send}
      </Button>
    </form>
  );
}
export const Reply = memo(function Reply({
  message,
  name,
  source,
}: {
  message: SessionMessage;
  name: string;
  source: boolean;
}) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <article className="session-reply">
      <strong>{name}</strong>
      {message.role === "agent" && message.guardrail && (
        <div
          className="rounded-md border border-amber-500 bg-amber-50 p-3 text-amber-950 dark:bg-amber-950 dark:text-amber-100"
          role="status"
        >
          {!!message.guardrail.rules.length && (
            <p>
              {message.guardrail.held
                ? S.guardrails.held(message.guardrail.rules.join(", "))
                : S.guardrails.flagged(message.guardrail.rules.join(", "))}
            </p>
          )}
          {!!message.guardrail.blocked?.length && (
            <p>{S.guardrails.blocked(message.guardrail.blocked.join(", "))}</p>
          )}
          {message.guardrail.incomplete && <p>{S.guardrails.incomplete}</p>}
          {message.guardrail.held && !revealed && (
            <Button size="sm" variant="outline" onClick={() => setRevealed(true)}>
              {S.guardrails.show}
            </Button>
          )}
        </div>
      )}
      {(message.role !== "agent" || !message.guardrail?.held || revealed) && (
        <>
          {source ? (
            <p className="profile-text">{message.text}</p>
          ) : (
            <FormattedReply text={message.text} />
          )}
          {message.failed && <Hint>{S.sessions.incomplete}</Hint>}
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(message.text);
                setCopied(true);
                setFailed(false);
              } catch {
                setFailed(true);
              }
            }}
          >
            {copied ? S.sessions.copied : S.sessions.copy}
          </Button>
          {failed && <Hint error>{S.sessions.copyError}</Hint>}
        </>
      )}
    </article>
  );
});
const Message = memo(function Message({
  message,
  name,
  source,
  sessionId,
}: {
  message: SessionMessage;
  name: string;
  source: boolean;
  sessionId: string;
}) {
  if (message.role === "notice")
    return (
      <p
        className={`text-muted-foreground text-sm shrink-0 ${message.text.startsWith(S.backend.codex.modelNoticePrefix) ? "break-words" : "truncate"}`}
        title={message.text}
      >
        {message.text}
      </p>
    );
  if (message.role === "tool" && message.tool.helper)
    return (
      <div className="rounded-md border px-3 py-2 text-sm">
        <strong>{S.helpers.asked(message.tool.helper.name)}</strong>
        {" · "}
        {S.tools.custom.statuses[message.tool.status]}
        {message.tool.input && (
          <p className="whitespace-pre-wrap break-words">
            {(() => {
              try {
                const task: unknown = JSON.parse(message.tool.input!)?.task;
                return typeof task === "string" ? task : message.tool.input;
              } catch {
                return message.tool.input;
              }
            })()}
          </p>
        )}
        {message.tool.helper.childSessionId && (
          <>
            {" "}
            {" · "}
            <a className="underline" href={sessionPath(message.tool.helper.childSessionId)}>
              {S.helpers.open}
            </a>
          </>
        )}
      </div>
    );
  if (message.role === "tool")
    return (
      <details className="rounded-md border p-3" aria-label={S.tools.custom.row(message.tool.name)}>
        <summary className="cursor-pointer break-words">
          <strong>{message.tool.name}</strong>
          {hasToolType(message.tool.detail) && (
            <>
              {" "}
              {"· "}
              {S.tools.custom.types[message.tool.type]}
            </>
          )}
          {" · "}
          {S.tools.custom.statuses[message.tool.status]}
          {message.tool.detail ? ` · ${message.tool.detail}` : ""}
          {" · "}
          {S.tools.custom.duration(message.tool.durationMs)}
        </summary>
        {message.tool.input !== undefined && (
          <div>
            <h4>{S.tools.custom.input}</h4>
            <pre className="whitespace-pre-wrap break-words font-mono text-sm">
              {message.tool.input}
            </pre>
          </div>
        )}
        <div>
          <h4>{S.tools.custom.output}</h4>
          <pre className="whitespace-pre-wrap break-words font-mono text-sm">{message.text}</pre>
        </div>
      </details>
    );
  return message.role === "user" ? (
    <div className="session-user">
      {!!message.attachments?.length && (
        <MessageImages sessionId={sessionId} attachments={message.attachments} />
      )}
      <p className="profile-text">{message.text}</p>
    </div>
  ) : (
    <Reply message={message} name={name} source={source} />
  );
});
export function SessionChat({
  session,
  agent,
  project,
  agentsReady,
  turn,
  sending,
  onSend,
  onStop,
  error,
  onReload,
  onCompare,
  onContinue,
  sessions = [],
  onTagsSaved,
  sendError,
}: {
  session: Session;
  agent?: SavedAgent;
  project?: SavedProject;
  agentsReady: boolean;
  turn?: SessionTurn;
  sending: boolean;
  onSend: (text: string, images?: SessionImageInput[]) => Promise<boolean>;
  onStop?: () => void;
  error: boolean;
  onReload?: (session: Session) => void;
  onCompare?: (button: HTMLButtonElement) => void;
  onContinue?: () => void;
  sessions?: SessionSummary[];
  onTagsSaved?: (session: Session) => void;
  sendError?: string;
}) {
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [source, setSource] = useState(false);
  const [showTrace, setShowTrace] = useState(false);
  const [updatingMemory, setUpdatingMemory] = useState(false);
  const [memoryStatus, setMemoryStatus] = useState("");
  const [memoryError, setMemoryError] = useState<SessionErrorCode | "storage">();
  const memoryPending = useRef(false);
  async function update() {
    if (memoryPending.current || sending || turn?.running) return;
    memoryPending.current = true;
    setUpdatingMemory(true);
    setMemoryStatus("");
    setMemoryError(undefined);
    try {
      const result = await updateMemory(session.id);
      setMemoryStatus(S.memory.outcomes[result.outcome]);
      try {
        onReload?.(await getSession(session.id));
      } catch {}
    } catch (error) {
      setMemoryError(
        error instanceof StorageError && Object.hasOwn(sessionErrors, error.code)
          ? (error.code as SessionErrorCode)
          : "storage",
      );
    } finally {
      memoryPending.current = false;
      setUpdatingMemory(false);
    }
  }
  const [streamingTooLong, setStreamingTooLong] = useState(false);
  const streaming = turn?.text ?? "";
  useEffect(() => {
    if (!turn?.running) setStreamingTooLong(false);
    else if (streaming.length > STREAMING_MARKDOWN_LIMIT) setStreamingTooLong(true);
  }, [streaming.length, turn?.running]);
  const plainStreaming = source || streamingTooLong || streaming.length > STREAMING_MARKDOWN_LIMIT;
  const throttledStreaming = useStreamingText(
    plainStreaming ? "" : streaming,
    !!turn?.running && !plainStreaming,
  );
  const visibleStreaming = plainStreaming ? streaming : throttledStreaming;
  useEffect(() => {
    let frame: number;
    const scroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (follow.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
      });
    };
    const observer = new MutationObserver(scroll);
    observer.observe(feed.current!, { childList: true, characterData: true, subtree: true });
    scroll();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  const atLimit = sessionAtLimit(session, 1);
  const isGemini = session.agentBackend === "gemini";
  const gemini = useGeminiConnection(isGemini, turn?.error);
  const connectionError =
    gemini.error ?? (isGemini && turn?.error === "notConnected" ? undefined : turn?.error);
  return (
    <div className="session-chat">
      <header className="session-header">
        <h1>{session.title}</h1>
        <div className="button-row">
          <Badge className="gap-2">
            {agent ? (
              <AgentLabel
                agent={{ ...agent, identity: { ...agent.identity, name: session.agentName } }}
                linked
              />
            ) : (
              session.agentName
            )}
          </Badge>
          {project && (
            <Badge className="gap-2">
              <Folder size={14} aria-hidden="true" />
              <a href={projectPath(project.id)} className="profile-text underline">
                {project.name}
              </a>
            </Badge>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={source}
            onClick={() => setSource((value) => !value)}
          >
            {source ? S.sessions.viewFormatted : S.sessions.viewSource}
          </Button>
          <Tabs
            value={showTrace ? "trace" : "conversation"}
            onValueChange={(value) => setShowTrace(value === "trace")}
          >
            <TabsList aria-label={S.sessions.trace.label}>
              <TabsTrigger value="conversation">{S.sessions.trace.conversation}</TabsTrigger>
              <TabsTrigger value="trace">{S.sessions.trace.label}</TabsTrigger>
            </TabsList>
          </Tabs>
          {!window.loom?.isWebBrowser && (
            <SessionShareControl session={session} disabled={sending || !!turn?.running} />
          )}
          {!window.loom?.isWebBrowser && (
            <SessionExportControl session={session} disabled={sending || !!turn?.running} />
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={
              sending ||
              !!turn?.running ||
              !session.messages.some((message) => message.role === "agent")
            }
            onClick={(event) => onCompare?.(event.currentTarget)}
          >
            {S.sessions.compare.button}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={
              sending ||
              !!turn?.running ||
              updatingMemory ||
              !session.messages.some((message) => message.role === "agent")
            }
            onClick={onContinue}
          >
            {S.sessions.continue.button}
          </Button>
          {agent?.memory.enabled && session.cliSessionId && (
            <Button
              size="sm"
              variant="ghost"
              aria-busy={updatingMemory}
              disabled={
                !agentsReady ||
                !!turn?.running ||
                sending ||
                updatingMemory ||
                sessionAtLimit(session, 1)
              }
              onClick={() => void update()}
            >
              {updatingMemory ? S.memory.updating : S.memory.update}
            </Button>
          )}
        </div>
      </header>
      <SessionTags key={session.id} session={session} sessions={sessions} onSaved={onTagsSaved} />
      {session.continuedFrom && (
        <SessionOrigin key={session.continuedFrom.sessionId} previous={session.continuedFrom} />
      )}
      {showTrace && <SessionTraceView sessionId={session.id} running={!!turn?.running} />}
      <div
        ref={feed}
        hidden={showTrace}
        className="session-feed"
        role="log"
        aria-label={S.sessions.feed}
        onScroll={() => {
          const element = feed.current!;
          follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
        }}
      >
        {session.messages.map((message) => (
          <Message
            key={message.id}
            message={message}
            sessionId={session.id}
            name={session.agentName}
            source={source}
          />
        ))}
        {turn?.running && (
          <article className="session-reply">
            <strong>{session.agentName}</strong>
            {plainStreaming ? (
              <p className="profile-text">
                {visibleStreaming}
                <span className="session-pulse" role="status" aria-label={S.sessions.running} />
              </p>
            ) : (
              <>
                <FormattedReply text={visibleStreaming} />
                <span className="session-pulse" role="status" aria-label={S.sessions.running} />
              </>
            )}
          </article>
        )}
      </div>
      <div className="session-footer" hidden={showTrace}>
        <p role="status" aria-live="polite" className="sr-only">
          {memoryStatus}
        </p>
        {memoryError === "busy" ? (
          <Hint error>{S.memory.busy}</Hint>
        ) : memoryError === "storage" || memoryError === "failed" || memoryError === "timeout" ? (
          <Hint error>{S.memory.updateError}</Hint>
        ) : (
          memoryError && (
            <SessionError
              code={memoryError}
              agentId={session.agentId}
              backend={session.agentBackend}
            />
          )
        )}
        {agentsReady && !agent && <Hint>{S.sessions.deletedAgent}</Hint>}
        {atLimit && <Hint>{S.sessions.limit}</Hint>}
        {gemini.error === "failed" ? (
          <RetryHint onRetry={gemini.retry}>{S.settings.geminiKey.loadError}</RetryHint>
        ) : (
          connectionError &&
          (turn?.reason ? (
            <Hint error>{turn.reason}</Hint>
          ) : (
            <SessionError
              code={connectionError}
              agentId={session.agentId}
              backend={session.agentBackend}
            />
          ))
        )}
        {error && <Hint error>{sendError ?? S.sessions.errors.failed}</Hint>}
        <Composer
          onStop={turn?.running ? onStop : undefined}
          disabled={
            !agent ||
            !agentsReady ||
            !!turn?.running ||
            sending ||
            updatingMemory ||
            atLimit ||
            gemini.checking ||
            !!gemini.error ||
            (isGemini && connectionError === "notInstalled")
          }
          imagesSupported={!!agent && supportsImages(agent.backend.id, agent.backend.model)}
          onSend={(text, images) => {
            setMemoryStatus("");
            setMemoryError(undefined);
            return images?.length ? onSend(text, images) : onSend(text);
          }}
        />
      </div>
    </div>
  );
}
