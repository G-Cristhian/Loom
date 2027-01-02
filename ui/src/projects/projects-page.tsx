import { useMemo, useRef, useState } from "react";
import { ToggleGroup } from "radix-ui";
import {
  ArrowUpDown,
  Calendar,
  ChevronRight,
  Clock,
  FileText,
  LayoutGrid,
  List,
  Plus,
  Search,
  SquareArrowOutUpRight,
  Tag,
  Users,
} from "lucide-react";
import type { SavedAgent } from "../../../src/agents/agent.js";
import { ITEM_TYPE_IDS } from "../../../src/item-types.js";
import type { SavedProject } from "../../../src/projects/project.js";
import type { SessionSummary } from "../../../src/sessions/session";
import { S } from "../../../src/strings";
import { AgentIconTile } from "../agent-card";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { fileName, useContextFileStatus } from "../context-file-list";
import { coverUrl } from "../lib/covers";
import { formatBytes } from "../lib/format-bytes";
import { NEW_PROJECT_ROUTE, agentPath, projectPath } from "../lib/hash-router";
import { DAY_MS, ago, daysFromToday } from "../lib/relative-time";
import { compareSessionSummaries, listSessions } from "../lib/session-store";
import { PROJECTS_VIEW_KEY } from "../lib/storage-keys";
import { useSavedList } from "../lib/use-saved-list";
import { SessionRows } from "../sessions/session-rows";
import { EmptyState, Hint, LibraryLink, NativeSelect } from "../shared";
import { PROJECT_ICONS, ProjectCard, ProjectCover, projectSummary } from "./project-card";

const text = S.projects.list;
const RECENT = 3;
type View = "grid" | "split";
const NO_FILTERS = { query: "", type: "", agent: "", time: "" };
type Sort = keyof typeof text.sorts;

function readView(): View {
  try {
    return localStorage.getItem(PROJECTS_VIEW_KEY) === "split" ? "split" : "grid";
  } catch {
    return "grid";
  }
}

function lastActivity(project: SavedProject, sessions: SessionSummary[]): string {
  return sessions
    .filter((session) => session.projectId === project.id)
    .map((session) => session.updatedAt)
    .reduce(
      (latest, time) => (time > latest ? time : latest),
      project.updatedAt ?? project.createdAt,
    );
}

function inPeriod(time: string, period: string): boolean {
  if (period === "today") return daysFromToday(new Date(time)) === 0;
  const days = period === "week" ? 7 : period === "month" ? 30 : 0;
  return !days || Date.now() - Date.parse(time) <= days * DAY_MS;
}

function ContextFiles({ project }: { project: SavedProject }) {
  const { statuses, loadError } = useContextFileStatus("project", project.id, project.contextFiles);
  return (
    <>
      <h3 className="with-icon">
        <FileText aria-hidden="true" />
        {text.contextFiles(project.contextFiles.length)}
      </h3>
      {loadError && <Hint error>{S.contextFiles.loadError}</Hint>}
      {project.contextFiles.length ? (
        <ul className="preview-files">
          {project.contextFiles.map((path) => {
            const status = statuses.find((item) => item.path === path);
            return (
              <li key={path} title={path}>
                <FileText aria-hidden="true" />
                <span>{fileName(path)}</span>
                {status && (
                  <span className="hint">
                    {status.state === "ok"
                      ? formatBytes(status.size)
                      : status.state === "missing"
                        ? S.contextFiles.notFound
                        : S.contextFiles.unreadable}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <Hint>{text.noFiles}</Hint>
      )}
    </>
  );
}

function ProjectPreview({ project, agents }: { project: SavedProject; agents: SavedAgent[] }) {
  const Icon = PROJECT_ICONS[project.type];
  const summary = projectSummary(project);
  return (
    <>
      <ProjectCover type={project.type} />
      <div className="preview-title">
        <h2>{project.name}</h2>
        <Badge className="with-icon">
          <Icon aria-hidden="true" />
          {S.types[project.type]}
        </Badge>
      </div>
      <p className={summary ? "profile-text line-clamp-6" : "hint"}>
        {summary || text.noDescription}
      </p>
      <h3 className="with-icon">
        <Users aria-hidden="true" />
        {text.assignedAgents}
      </h3>
      {agents.length ? (
        <ul className="preview-agents">
          {agents.map((agent) => (
            <li key={agent.id}>
              <a href={agentPath(agent.id)}>
                <AgentIconTile identity={agent.identity} />
                {agent.identity.name}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <Hint>{text.noAgents}</Hint>
      )}
      <ContextFiles project={project} />
      <Button asChild className="self-start">
        <a href={projectPath(project.id)}>
          <SquareArrowOutUpRight aria-hidden="true" />
          {S.projects.open}
        </a>
      </Button>
    </>
  );
}

export function ProjectsPage({
  projects,
  agents,
  loading,
  loadError,
}: {
  projects: SavedProject[];
  agents: SavedAgent[];
  loading: boolean;
  loadError: boolean;
}) {
  const sessions = useSavedList(listSessions, compareSessionSummaries);
  const [view, setView] = useState(readView);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [sort, setSort] = useState<Sort>("activity");
  const [selectedId, setSelectedId] = useState("");
  const preview = useRef<HTMLElement>(null);
  const names = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const activity = useMemo(
    () => new Map(projects.map((project) => [project.id, lastActivity(project, sessions.items)])),
    [projects, sessions.items],
  );
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const members = (project: SavedProject) =>
    project.agents.flatMap((id) => agentsById.get(id) ?? []);

  const words = filters.query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = projects
    .filter((project) => {
      const content =
        `${project.name}\n${projectSummary(project)}\n${S.types[project.type]}`.toLowerCase();
      return (
        (!filters.type || project.type === filters.type) &&
        (!filters.agent || project.agents.includes(filters.agent)) &&
        inPeriod(activity.get(project.id)!, filters.time) &&
        words.every((word) => content.includes(word))
      );
    })
    .sort(
      (a, b) =>
        (sort === "name"
          ? 0
          : sort === "created"
            ? b.createdAt.localeCompare(a.createdAt)
            : activity.get(b.id)!.localeCompare(activity.get(a.id)!)) ||
        a.name.localeCompare(b.name),
    );
  const selected = shown.find((project) => project.id === selectedId) ?? shown[0];

  function changeView(value: string) {
    if (value !== "grid" && value !== "split") return;
    setView(value);
    setFilters((current) => ({ ...NO_FILTERS, type: current.type }));
    try {
      localStorage.setItem(PROJECTS_VIEW_KEY, value);
    } catch {}
  }
  const filter = (key: keyof typeof NO_FILTERS) => ({
    value: filters[key],
    onChange: (event: { target: { value: string } }) =>
      setFilters((current) => ({ ...current, [key]: event.target.value })),
  });

  const typeFilter = (
    <label className="icon-select">
      <Tag aria-hidden="true" />
      <NativeSelect aria-label={text.typeFilter} {...filter("type")}>
        <option value="">{view === "grid" ? text.allCategories : text.allTypes}</option>
        {ITEM_TYPE_IDS.map((type) => (
          <option key={type} value={type}>
            {S.types[type]}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
  const sortSelect = (
    <label className="icon-select">
      <ArrowUpDown aria-hidden="true" />
      <NativeSelect
        aria-label={text.sort}
        value={sort}
        onChange={(event) => setSort(event.target.value as Sort)}
      >
        {Object.entries(text.sorts).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
  const noMatches = (
    <EmptyState>
      <p role="status">{text.noMatches}</p>
      <Button type="button" variant="outline" onClick={() => setFilters(NO_FILTERS)}>
        {S.library.clearFilters}
      </Button>
    </EmptyState>
  );

  const head = (
    <div className="page-head">
      <div className="profile-title">
        <h1 id="projects-title">{S.nav.projects}</h1>
        {projects.length > 0 && view === "grid" && <Badge>{projects.length}</Badge>}
      </div>
      {(projects.length > 0 || loadError) && (
        <div className="button-row">
          {projects.length > 0 && (
            <ToggleGroup.Root
              type="single"
              value={view}
              onValueChange={changeView}
              aria-label={S.library.view}
              className="segmented-switch library-view"
            >
              <ToggleGroup.Item value="grid" aria-label={S.library.grid} title={S.library.grid}>
                <LayoutGrid aria-hidden="true" />
              </ToggleGroup.Item>
              <ToggleGroup.Item value="split" aria-label={S.library.list} title={S.library.list}>
                <List aria-hidden="true" />
              </ToggleGroup.Item>
            </ToggleGroup.Root>
          )}
          <Button asChild>
            <a href={NEW_PROJECT_ROUTE}>
              <Plus aria-hidden="true" />
              {S.home.newProject}
            </a>
          </Button>
        </div>
      )}
    </div>
  );

  if (!projects.length) {
    return (
      <section aria-labelledby="projects-title" className="projects-page">
        {head}
        {loading ? (
          <Hint>{text.loading}</Hint>
        ) : (
          !loadError && (
            <EmptyState className="projects-empty">
              <span className="folder-art" aria-hidden="true">
                <img src={coverUrl("mirror-lake")} alt="" draggable={false} />
                <span />
              </span>
              <h2>{S.home.noProjects}</h2>
              <p>{text.emptyHint}</p>
              <Button asChild>
                <a href={NEW_PROJECT_ROUTE}>
                  <Plus aria-hidden="true" />
                  {S.home.newProject}
                </a>
              </Button>
            </EmptyState>
          )
        )}
      </section>
    );
  }

  if (view === "split")
    return (
      <section aria-labelledby="projects-title" className="projects-page">
        <Card className="project-split">
          {head}
          <div className="project-split-list">
            <div className="split-filters">
              <div className="library-search">
                <Search aria-hidden="true" />
                <input
                  type="search"
                  aria-label={text.search}
                  placeholder={text.searchPlaceholder}
                  {...filter("query")}
                />
              </div>
              {typeFilter}
            </div>
            {sortSelect}
            {shown.length ? (
              <ul>
                {shown.map((project) => {
                  const Icon = PROJECT_ICONS[project.type];
                  return (
                    <li key={project.id}>
                      <button
                        type="button"
                        aria-pressed={project === selected}
                        onClick={() => {
                          setSelectedId(project.id);
                          preview.current?.scrollIntoView?.({ block: "nearest" });
                        }}
                      >
                        <ProjectCover type={project.type} />
                        <span className="split-row-text">
                          <strong>{project.name}</strong>
                          <Badge className="with-icon">
                            <Icon aria-hidden="true" />
                            {S.types[project.type]}
                          </Badge>
                          <span className="with-icon hint">
                            <Clock aria-hidden="true" />
                            {text.updated(ago(activity.get(project.id)!))}
                          </span>
                        </span>
                        <ChevronRight aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              noMatches
            )}
          </div>
          <aside ref={preview} className="project-split-preview" aria-label={text.preview}>
            {selected && (
              <ProjectPreview key={selected.id} project={selected} agents={members(selected)} />
            )}
          </aside>
        </Card>
      </section>
    );

  return (
    <section aria-labelledby="projects-title" className="projects-page">
      {head}
      <div className="library-filters">
        {typeFilter}
        <label className="icon-select">
          <Users aria-hidden="true" />
          <NativeSelect aria-label={text.agentFilter} {...filter("agent")}>
            <option value="">{text.allAgents}</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.identity.name}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="icon-select">
          <Calendar aria-hidden="true" />
          <NativeSelect aria-label={text.timeFilter} {...filter("time")}>
            <option value="">{text.anyTime}</option>
            {Object.entries(text.times).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <span className="filter-divider" aria-hidden="true" />
        {sortSelect}
      </div>
      {shown.length ? (
        <ul className="project-cards">
          {shown.map((project) => (
            <li key={project.id}>
              <LibraryLink href={projectPath(project.id)}>
                <ProjectCard
                  project={project}
                  agents={members(project)}
                  activity={activity.get(project.id)!}
                />
              </LibraryLink>
            </li>
          ))}
        </ul>
      ) : (
        <Card className="panel">{noMatches}</Card>
      )}
      <section aria-labelledby="project-sessions-title">
        <Card className="panel sessions-panel">
          <h2 id="project-sessions-title">{S.library.recentSessions}</h2>
          <SessionRows
            sessions={sessions.items.filter(
              (session) => session.projectId && names.has(session.projectId),
            )}
            limit={RECENT}
            projectNames={names}
            empty={text.noSessions}
            loading={sessions.loading}
            loadError={sessions.loadError}
            onRetry={sessions.reload}
          />
        </Card>
      </section>
    </section>
  );
}
