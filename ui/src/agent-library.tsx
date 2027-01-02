import { useState } from "react";
import { ToggleGroup } from "radix-ui";
import { ArrowRight, Bot, LayoutGrid, List, Plus, Search } from "lucide-react";
import type { SavedAgent } from "../../src/agents/agent.js";
import { modelLabel } from "../../src/agents/agent-data.js";
import { S } from "../../src/strings";
import { AgentCard, AgentIconTile } from "./agent-card";
import { AgentMenu } from "./agent-menu";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { NEW_AGENT_ROUTE, agentPath, sessionPath } from "./lib/hash-router";
import { ago } from "./lib/relative-time";
import { compareSessionSummaries, listSessions } from "./lib/session-store";
import { AGENTS_VIEW_KEY } from "./lib/storage-keys";
import { useSavedList } from "./lib/use-saved-list";
import { EmptyState, Hint, LibraryLink, NativeSelect, RetryHint } from "./shared";
import { ImportAgents } from "./transfer/import-agents";

const text = S.library;
const RECENT = 3;
type View = "grid" | "list";

function readView(): View {
  try {
    return localStorage.getItem(AGENTS_VIEW_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

function RecentSessions({ agents }: { agents: SavedAgent[] }) {
  const { items, loading, loadError, reload } = useSavedList(listSessions, compareSessionSummaries);
  return (
    <section aria-labelledby="library-sessions" className="library-sessions">
      <div className="library-sessions-head">
        <h2 id="library-sessions">{text.recentSessions}</h2>
        <a href="#/sessions">
          {text.viewAll}
          <ArrowRight aria-hidden="true" />
        </a>
      </div>
      {loading ? (
        <Hint>{S.sessions.loading}</Hint>
      ) : loadError ? (
        <RetryHint onRetry={reload}>{S.sessions.listError}</RetryHint>
      ) : !items.length ? (
        <Hint>{S.home.noSessions}</Hint>
      ) : (
        <ul>
          {items.slice(0, RECENT).map((session) => (
            <li key={session.id}>
              <a href={sessionPath(session.id)}>
                <AgentIconTile
                  identity={agents.find((agent) => agent.id === session.agentId)?.identity}
                />
                <span>{session.title}</span>
                <span>{session.agentName}</span>
                <time dateTime={session.updatedAt}>{ago(session.updatedAt)}</time>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AgentLibrary({
  agents,
  onImported,
  onDelete,
}: {
  agents: SavedAgent[];
  onImported: () => Promise<void>;
  onDelete: (agent: SavedAgent) => void;
}) {
  const [query, setQuery] = useState("");
  const [chosenRole, setRole] = useState("");
  const [view, setView] = useState(readView);
  const [exported, setExported] = useState("");
  const roles = [...new Set(agents.map((agent) => agent.identity.role).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b),
  );
  const role = roles.includes(chosenRole) ? chosenRole : "";
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = agents.filter(({ identity, backend }) => {
    const content = [identity.name, identity.role, identity.description, modelLabel(backend)]
      .join("\n")
      .toLowerCase();
    return (!role || identity.role === role) && words.every((word) => content.includes(word));
  });
  function changeView(value: string) {
    if (value !== "grid" && value !== "list") return;
    setView(value);
    try {
      localStorage.setItem(AGENTS_VIEW_KEY, value);
    } catch {}
  }
  return (
    <ImportAgents onImported={onImported}>
      {(importButton, importStatus) => (
        <section aria-labelledby="agent-library-title" className="agent-library">
          <div className="page-head">
            <h1 id="agent-library-title">{S.nav.agentLibrary}</h1>
            <div className="button-row">
              {importButton}
              <Button asChild>
                <a href={NEW_AGENT_ROUTE}>
                  <Plus aria-hidden="true" />
                  {S.home.newAgent}
                </a>
              </Button>
            </div>
          </div>
          {importStatus}
          <p className="hint" role="status" aria-live="polite">
            {exported}
          </p>
          {agents.length === 0 ? (
            <Card className="panel">
              <EmptyState>
                <Bot aria-hidden="true" className="empty-icon" />
                <p>{S.home.noAgents}</p>
              </EmptyState>
            </Card>
          ) : (
            <>
              <div className="library-filters">
                <div className="library-search">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    aria-label={text.search}
                    placeholder={text.searchPlaceholder}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </div>
                <NativeSelect
                  value={role}
                  aria-label={text.roleFilter}
                  onChange={(event) => setRole(event.target.value)}
                >
                  <option value="">{text.allRoles}</option>
                  {roles.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </NativeSelect>
                <ToggleGroup.Root
                  type="single"
                  value={view}
                  onValueChange={changeView}
                  aria-label={text.view}
                  className="segmented-switch library-view"
                >
                  <ToggleGroup.Item value="grid" aria-label={text.grid} title={text.grid}>
                    <LayoutGrid aria-hidden="true" />
                  </ToggleGroup.Item>
                  <ToggleGroup.Item value="list" aria-label={text.list} title={text.list}>
                    <List aria-hidden="true" />
                  </ToggleGroup.Item>
                </ToggleGroup.Root>
              </div>
              {shown.length ? (
                <ul className="agent-cards" data-view={view}>
                  {shown.map((agent) => (
                    <li key={agent.id}>
                      <LibraryLink href={agentPath(agent.id)}>
                        <AgentCard agent={agent} imported={agent.imported} />
                      </LibraryLink>
                      <AgentMenu
                        agent={agent}
                        className="agent-card-menu"
                        onDelete={() => onDelete(agent)}
                        onExported={setExported}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <Card className="panel">
                  <EmptyState>
                    <p role="status">{text.noMatches}</p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setQuery("");
                        setRole("");
                      }}
                    >
                      {text.clearFilters}
                    </Button>
                  </EmptyState>
                </Card>
              )}
              <RecentSessions agents={agents} />
            </>
          )}
        </section>
      )}
    </ImportAgents>
  );
}
