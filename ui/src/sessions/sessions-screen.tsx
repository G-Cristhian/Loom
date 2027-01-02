import { MessageSquare } from "lucide-react";
import { ScreenHeading, ScreenMetrics } from "../screen-layout";
import { screenCopy } from "../screen-copy";
import { requestError } from "../lib/bridge-request";
import { useEffect, useRef, useState } from "react";
import type { Profile } from "../../../src/profile/profile";
import { S } from "../../../src/strings";
import { sessionErrors } from "../../../src/agents/import-review";
import {
  sessionSummary,
  type Session,
  type SessionInput,
  type SessionMessage,
  type SessionSummary,
} from "../../../src/sessions/session";
import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import type { SavedTemplate } from "../../../src/templates/template";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { EmptyState, Field, Hint, LibraryLink, mediumDateFormat } from "../shared";
import { MAX_SESSION_SEARCH_QUERY } from "../../../src/sessions/session-search";
import {
  NEW_SESSION_ROUTE,
  sessionContinuePath,
  sessionPath,
  type SessionPreset,
} from "../lib/hash-router";
import { StorageError } from "../../../src/storage-result";
import {
  getSession,
  listSessions,
  onSessionEvent,
  sendSession,
  stopSession,
} from "../lib/session-store";
import { SessionReplies } from "./session-replies";
import { SessionChat } from "./session-chat";
import { SessionLauncher } from "./session-launcher";
import { SessionEditorLayout } from "./session-editor-layout";
import type { SessionTurn } from "./use-session-events";
import { useSessionSearch } from "./use-session-search";
import { SessionComparePicker } from "./session-compare-picker";
import { sessionComparePath } from "../lib/hash-router";
import { SessionTagBadges, SessionTagFilter, useSessionTagFilter } from "./session-tag-filter";

function withReplies(session: Session, messages: SessionMessage[] = []): Session {
  if (!messages.length) return session;
  const merged = [...session.messages];
  for (const message of messages) {
    const index = merged.findIndex((item) => item.id === message.id);
    if (index < 0) merged.push(message);
    else if (
      merged[index].role === "tool" &&
      merged[index].tool.status === "running" &&
      message.role === "tool" &&
      message.tool.status !== "running"
    )
      merged[index] = message;
  }
  return { ...session, messages: merged, updatedAt: messages.at(-1)!.createdAt };
}
function sortItems(items: SessionSummary[]) {
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}
export function SessionsScreen({
  profile,
  id,
  preset,
  continuing = false,
  agents,
  projects,
  templates,
  loadingResources,
  resourcesError,
  turns,
  navigate,
}: {
  profile?: Profile;
  id: string;
  agents: SavedAgent[];
  projects: SavedProject[];
  templates: SavedTemplate[];
  loadingResources: boolean;
  resourcesError: boolean;
  turns: Record<string, SessionTurn>;
  navigate: (path: string) => void;
  continuing?: boolean;
  preset?: SessionPreset;
}) {
  const [query, setQuery] = useState("");
  const search = useSessionSearch(query);
  const searchInput = useRef<HTMLInputElement>(null);
  function clearSearch() {
    setQuery("");
    searchInput.current?.focus();
  }
  const [items, setItems] = useState<SessionSummary[]>([]);
  const tagFilter = useSessionTagFilter(items);
  const firstTagToggle = useRef<HTMLButtonElement>(null);
  function clearTags() {
    tagFilter.clear();
    (firstTagToggle.current ?? searchInput.current)?.focus();
  }
  const summaries = new Map(items.map((item) => [item.id, item]));
  const filteredItems = items.filter(tagFilter.matches);
  const filteredResults =
    search.response?.results.filter((item) => tagFilter.matches(summaries.get(item.id))) ?? [];
  const matchCount = search.active ? filteredResults.length : filteredItems.length;
  const matchesReady =
    !search.active || (!!search.response && !search.loading && !search.stale && !search.error);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [retryList, setRetryList] = useState(0);
  const [compareOpen, setCompareOpen] = useState(false);
  const compareTrigger = useRef<HTMLButtonElement>(null);
  const [session, setSession] = useState<Session>();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [loadingSession, setLoadingSession] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retrySession, setRetrySession] = useState(0);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string>();
  const pending = useRef(false);
  const routeKey = continuing ? `${id}/continue` : id;
  const route = useRef(routeKey);
  const replies = useRef(new SessionReplies());
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  route.current = routeKey;
  const isNew = id === "new" && !continuing;
  const isLauncher = isNew || continuing;
  function patchRow(saved: Session) {
    if (saved.hidden) return;
    setItems((current) =>
      sortItems([...current.filter((item) => item.id !== saved.id), sessionSummary(saved)]),
    );
  }
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setListError(false);
    void listSessions()
      .then((saved) => {
        if (!cancelled)
          setItems((current) =>
            sortItems([...new Map([...saved, ...current].map((item) => [item.id, item])).values()]),
          );
      })
      .catch(() => {
        if (!cancelled) setListError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [retryList]);
  useEffect(() => {
    let cancelled = false;
    setSendError(undefined);
    setLoadError(false);
    if (!id || isNew) {
      setSession(undefined);
      setLoadingSession(false);
      return;
    }
    setLoadingSession(true);
    replies.current.beginLoad(id);
    void getSession(id)
      .then((saved) => {
        if (!cancelled) {
          const updated = withReplies(saved, replies.current.get(id));
          setSession((current) =>
            withReplies(updated, current?.id === updated.id ? current.messages : []),
          );
          patchRow(updated);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      })
      .finally(() => {
        replies.current.endLoad(id);
        if (!cancelled) setLoadingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, isNew, continuing, retrySession]);
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = onSessionEvent((event) => {
      if (event.type === "started") {
        replies.current.start(event.sessionId);
        if (!itemsRef.current.some((item) => item.id === event.sessionId))
          setRetryList((value) => value + 1);
      } else if (event.type === "done" || event.type === "message") {
        replies.current.add(event.sessionId, event.message);
        setSession((current) =>
          current?.id === event.sessionId ? withReplies(current, [event.message]) : current,
        );
        setItems((current) =>
          sortItems(
            current.map((item) =>
              item.id === event.sessionId ? { ...item, updatedAt: event.message.createdAt } : item,
            ),
          ),
        );
      }
      const current = sessionRef.current;
      const needsCliId =
        event.type === "done" &&
        route.current === event.sessionId &&
        current?.id === event.sessionId &&
        !current.cliSessionId &&
        agentsRef.current.some((agent) => agent.id === current.agentId && agent.memory.enabled);
      if (event.type === "error" || needsCliId) {
        replies.current.beginLoad(event.sessionId);
        void getSession(event.sessionId)
          .then((saved) => {
            if (cancelled) return;
            const updated = withReplies(saved, replies.current.get(saved.id));
            if (route.current === saved.id) {
              setSession((current) =>
                withReplies(updated, current?.id === updated.id ? current.messages : []),
              );
              setLoadError(false);
            }
            patchRow(updated);
          })
          .catch(() => {
            if (!cancelled && event.type === "error" && route.current === event.sessionId)
              setLoadError(true);
          })
          .finally(() => replies.current.endLoad(event.sessionId));
      }
      if (event.type === "done" || event.type === "error") replies.current.finish(event.sessionId);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  async function send(input: SessionInput): Promise<boolean> {
    if (pending.current) return false;
    pending.current = true;
    setSending(true);
    setSendError(undefined);
    const previousRoute = routeKey;
    try {
      const result = await sendSession(isLauncher ? null : id, input);
      if ("error" in result) {
        if (route.current === previousRoute) setSendError(sessionErrors[result.error]);
        return false;
      }
      if (route.current === previousRoute) {
        if (isLauncher) navigate(sessionPath(result.sessionId));
        else setRetrySession((value) => value + 1);
      }
      return true;
    } catch (error) {
      if (route.current === previousRoute)
        setSendError(
          requestError(
            error,
            error instanceof StorageError && error.code === "imagesUnsupported"
              ? S.sessions.images.unsupported
              : error instanceof StorageError && error.code === "continuationUnavailable"
                ? S.sessions.continue.loadError
                : S.sessions.errors.failed,
          ),
        );
      return false;
    } finally {
      pending.current = false;
      setSending(false);
    }
  }
  const newButton = (
    <Button asChild>
      <a href={NEW_SESSION_ROUTE}>{S.sessions.newSession}</a>
    </Button>
  );
  const project = projects.find((item) => item.id === session?.projectId);
  let pane;
  if (isNew)
    pane = (
      <SessionLauncher
        key={`new:${preset?.agentId ?? ""}:${preset?.projectId ?? ""}`}
        preset={preset}
        profile={profile}
        agents={agents}
        projects={projects}
        templates={templates}
        loading={loadingResources}
        resourcesError={resourcesError}
        sending={sending}
        error={sendError}
        onSend={send}
      />
    );
  else if (!id)
    pane = (
      <div className="session-overview">
        <ScreenHeading
          icon={MessageSquare}
          title={S.sessions.title}
          description={screenCopy.sessions}
        />
        {!loading && !listError && (
          <ScreenMetrics
            items={[
              { label: screenCopy.savedSessions, value: items.length },
              {
                label: screenCopy.running,
                value: Object.values(turns).filter((turn) => turn.running).length,
              },
            ]}
          />
        )}
        {!!items.length && (
          <section className="recent-conversations">
            <h2>{screenCopy.recent}</h2>
            <div className="overview-cards">
              {filteredItems.slice(0, 6).map((item) => (
                <a className="overview-card" key={item.id} href={sessionPath(item.id)}>
                  <MessageSquare aria-hidden="true" />
                  <h3>{item.title}</h3>
                  <Hint>{item.agentName}</Hint>
                  <p className="line-clamp-2">{item.preview}</p>
                  <time dateTime={item.updatedAt}>
                    {mediumDateFormat.format(new Date(item.updatedAt))}
                  </time>
                </a>
              ))}
            </div>
          </section>
        )}
        <EmptyState>
          {!loading && !listError && !items.length && (
            <>
              <h2>{S.sessions.empty}</h2>
              <p>{S.sessions.emptyHint}</p>
              {newButton}
            </>
          )}
        </EmptyState>
      </div>
    );
  else if (loadError)
    pane = (
      <EmptyState>
        <Hint error>{continuing ? S.sessions.continue.loadError : S.sessions.loadError}</Hint>
        <Button variant="outline" onClick={() => setRetrySession((value) => value + 1)}>
          {S.common.retry}
        </Button>
        {continuing && (
          <a className="underline" href={NEW_SESSION_ROUTE}>
            {S.sessions.continue.startFresh}
          </a>
        )}
      </EmptyState>
    );
  else if (continuing && session?.id === id)
    pane = (
      <SessionLauncher
        key={`continue:${id}`}
        continuation={session}
        profile={profile}
        agents={agents}
        projects={projects}
        templates={templates}
        loading={loadingResources}
        resourcesError={resourcesError}
        sending={sending}
        error={sendError}
        onSend={send}
      />
    );
  else if (session?.id === id)
    pane = (
      <SessionChat
        key={id}
        session={session}
        agent={agents.find((agent) => agent.id === session.agentId)}
        project={project}
        sessions={items}
        onTagsSaved={(saved) => {
          setSession((current) =>
            current?.id === saved.id ? { ...current, tags: saved.tags } : current,
          );
          setItems((current) =>
            current.map((item) => (item.id === saved.id ? { ...item, tags: saved.tags } : item)),
          );
        }}
        agentsReady={!loadingResources && !resourcesError}
        turn={turns[id]}
        sending={sending}
        error={!!sendError}
        sendError={sendError}
        onCompare={(button) => {
          compareTrigger.current = button;
          setCompareOpen(true);
        }}
        onContinue={() => navigate(sessionContinuePath(id))}
        onStop={() => {
          void stopSession(id).catch(() => setSendError(S.sessions.errors.failed));
        }}
        onReload={(saved) => {
          if (route.current === saved.id) setSession(saved);
          patchRow(saved);
        }}
        onSend={(text, images) =>
          send({
            agentId: session.agentId,
            ...(session.projectId ? { projectId: session.projectId } : {}),
            text,
            ...(images?.length ? { images } : {}),
          })
        }
      />
    );
  else if (loadingSession)
    pane = (
      <EmptyState>
        <Hint>{S.sessions.loading}</Hint>
      </EmptyState>
    );
  if (!isLauncher && !loadError && session?.id === id && project?.localPath?.trim()) {
    pane = (
      <SessionEditorLayout key={`${project.id}:${project.localPath}`} project={project}>
        {pane}
      </SessionEditorLayout>
    );
  }
  return (
    <div className="sessions-layout" data-detail={!!id}>
      {compareOpen && (
        <SessionComparePicker
          currentId={id}
          sessions={items}
          loading={loading}
          error={listError}
          onRetry={() => setRetryList((value) => value + 1)}
          onClose={() => setCompareOpen(false)}
          returnFocus={() => compareTrigger.current?.focus()}
          onSelect={(rightId) => {
            setCompareOpen(false);
            navigate(sessionComparePath(id, rightId));
          }}
        />
      )}
      <aside className="sessions-list" aria-label={S.sessions.list}>
        <div className="sessions-list-header">
          <h2>{S.sessions.title}</h2>
          {newButton}
          <div className="session-search-field">
            <Field label={S.sessions.search.label}>
              <Input
                ref={searchInput}
                type="search"
                placeholder={S.sessions.search.placeholder}
                maxLength={MAX_SESSION_SEARCH_QUERY}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    clearSearch();
                  }
                }}
              />
            </Field>
            {query && (
              <Button variant="ghost" size="sm" onClick={clearSearch}>
                {S.sessions.search.clear}
              </Button>
            )}
          </div>
          <SessionTagFilter filter={tagFilter} firstToggle={firstTagToggle} onClear={clearTags} />
        </div>
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          <span key={search.announcement?.key}>{search.announcement?.text}</span>
        </div>
        {(!!tagFilter.tags.length || tagFilter.changed) && (
          <p
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="text-sm text-muted-foreground"
          >
            {tagFilter.changed && matchesReady && (
              <span key={tagFilter.selected.join(",")}>{S.sessions.tags.matches(matchCount)}</span>
            )}
          </p>
        )}
        {!!tagFilter.selected.length &&
          !matchCount &&
          (search.active
            ? !!search.response && !search.loading && !search.error
            : !loading && !listError) && (
            <EmptyState>
              <Hint>{S.sessions.tags.noMatches}</Hint>
              <Button variant="outline" onClick={clearTags}>
                {S.sessions.tags.clear}
              </Button>
            </EmptyState>
          )}
        {search.active ? (
          <>
            {search.loading && <Hint>{S.sessions.search.loading}</Hint>}
            {search.error && (
              <EmptyState>
                <Hint error>{S.sessions.search.error}</Hint>
                <Button variant="outline" onClick={search.retry}>
                  {S.common.retry}
                </Button>
              </EmptyState>
            )}
            {search.response && (
              <>
                {!search.response.results.length && !tagFilter.selected.length && (
                  <EmptyState>
                    <Hint>{S.sessions.search.noResults(search.query)}</Hint>
                  </EmptyState>
                )}
                <ul>
                  {filteredResults.map((item) => (
                    <li key={item.id}>
                      <LibraryLink href={sessionPath(item.id)} active={item.id === id}>
                        <Card className="library-card session-search-result">
                          <strong>{item.title}</strong>
                          <SessionTagBadges tags={summaries.get(item.id)?.tags} />
                          <span>{item.agentName}</span>
                          <time dateTime={item.updatedAt}>
                            {mediumDateFormat.format(new Date(item.updatedAt))}
                          </time>
                          <p className="session-search-snippet">
                            {item.snippet.cutBefore && S.sessions.search.ellipsis}
                            {item.snippet.before}
                            <mark>{item.snippet.match}</mark>
                            {item.snippet.after}
                            {item.snippet.cutAfter && S.sessions.search.ellipsis}
                          </p>
                        </Card>
                      </LibraryLink>
                    </li>
                  ))}
                </ul>
                {search.response.more && <Hint>{S.sessions.search.more}</Hint>}
              </>
            )}
          </>
        ) : (
          <>
            {loading && <Hint>{S.sessions.loading}</Hint>}
            {listError && (
              <div>
                <Hint error>{S.sessions.listError}</Hint>
                <Button variant="outline" onClick={() => setRetryList((value) => value + 1)}>
                  {S.common.retry}
                </Button>
              </div>
            )}
            <ul>
              {filteredItems.map((item) => (
                <li key={item.id}>
                  <LibraryLink href={sessionPath(item.id)} active={item.id === id}>
                    <Card className="library-card">
                      <strong>{item.title}</strong>
                      <span className="session-list-agent">{item.agentName}</span>
                      <span>{item.preview}</span>
                      <SessionTagBadges tags={item.tags} />
                      <time dateTime={item.updatedAt}>
                        {mediumDateFormat.format(new Date(item.updatedAt))}
                      </time>
                    </Card>
                  </LibraryLink>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>
      <section className="sessions-pane">
        {!isNew && resourcesError && <Hint error>{S.sessions.resourcesError}</Hint>}
        {pane}
      </section>
    </div>
  );
}
