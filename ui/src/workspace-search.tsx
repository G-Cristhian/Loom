import { useEffect, useId, useState, type KeyboardEvent } from "react";
import {
  Bot,
  Calendar,
  Folder,
  Search,
  SquarePlay,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { SavedProject } from "../../src/projects/project.js";
import { MAX_SESSION_SEARCH_QUERY } from "../../src/sessions/session-search";
import type { SavedTeam } from "../../src/teams/team.js";
import { S } from "../../src/strings";
import {
  agentPath,
  projectPath,
  schedulePath,
  sessionPath,
  teamPath,
  workflowPath,
} from "./lib/hash-router";
import { listSchedules } from "./lib/schedule-store";
import { listWorkflows } from "./lib/workflow-store";
import { useSessionSearch } from "./sessions/use-session-search";
import { Hint } from "./shared";

const text = S.workspaceSearch;
const GROUP_LIMIT = 5;
interface Named {
  id: string;
  name: string;
  detail?: string;
}
interface Loaded {
  schedules: Named[];
  workflows: Named[];
  failed: boolean;
}

export function WorkspaceSearch({
  agents,
  projects,
  teams,
}: {
  agents: SavedAgent[];
  projects: SavedProject[];
  teams: SavedTeam[];
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>();
  const query = value.trim().toLowerCase();
  const expanded = open && query.length > 0;
  const sessions = useSessionSearch(expanded ? value : "");

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    void Promise.allSettled([listSchedules(), listWorkflows()]).then(([schedules, workflows]) => {
      if (cancelled) return;
      setLoaded({
        schedules: schedules.status === "fulfilled" ? schedules.value : [],
        workflows: workflows.status === "fulfilled" ? workflows.value : [],
        failed: schedules.status === "rejected" || workflows.status === "rejected",
      });
    });
    return () => {
      cancelled = true;
    };
  }, [expanded]);

  const named = (
    label: string,
    icon: LucideIcon,
    path: (id: string) => string,
    items: Named[],
  ) => ({
    label,
    icon,
    items: expanded
      ? items
          .filter((item) => item.name.toLowerCase().includes(query))
          .slice(0, GROUP_LIMIT)
          .map((item) => ({
            key: item.id,
            href: path(item.id),
            name: item.name,
            detail: item.detail,
          }))
      : [],
  });
  const sessionResults =
    sessions.active && !sessions.stale ? (sessions.response?.results ?? []) : [];
  let count = 0;
  const groups = [
    named(
      S.nav.agents,
      Bot,
      agentPath,
      agents.map(({ id, identity }) => ({ id, name: identity.name, detail: identity.role })),
    ),
    named(
      S.nav.projects,
      Folder,
      projectPath,
      projects.map(({ id, name, type }) => ({ id, name, detail: S.types[type] })),
    ),
    named(
      S.nav.teams,
      Users,
      teamPath,
      teams.map(({ id, name, type }) => ({ id, name, detail: S.types[type] })),
    ),
    named(S.nav.schedules, Calendar, schedulePath, loaded?.schedules ?? []),
    named(S.nav.workflows, Workflow, workflowPath, loaded?.workflows ?? []),
    {
      label: S.nav.sessions,
      icon: SquarePlay,
      items: sessionResults.slice(0, GROUP_LIMIT).map(({ id, title, snippet }) => ({
        key: id,
        href: sessionPath(id),
        name: title,
        detail: `${snippet.before}${snippet.match}${snippet.after}`,
      })),
    },
  ]
    .filter((group) => group.items.length)
    .map((group) => ({
      ...group,
      items: group.items.map((item) => ({ ...item, index: count++ })),
    }));
  const options = groups.flatMap((group) => group.items);
  const current = Math.min(active, options.length - 1);
  const optionId = (index: number) => `${id}-option-${index}`;
  const failed = loaded?.failed || (sessions.active && !sessions.stale && sessions.error);
  const loading = !loaded || (sessions.active && sessions.stale);

  useEffect(() => {
    if (expanded && current >= 0)
      document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  }, [expanded, current]);

  function finish() {
    setValue("");
    setOpen(false);
    setActive(0);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!expanded) setOpen(true);
      else if (options.length)
        setActive(
          (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length,
        );
    } else if (event.key === "Enter" && expanded && options[current]) {
      event.preventDefault();
      location.hash = options[current].href;
      finish();
    }
  }

  return (
    <div
      className="workspace-search"
      role="search"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Search aria-hidden="true" />
      <input
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        maxLength={MAX_SESSION_SEARCH_QUERY}
        aria-label={text.label}
        placeholder={text.placeholder}
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? `${id}-list` : undefined}
        aria-activedescendant={expanded && current >= 0 ? optionId(current) : undefined}
        value={value}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onKeyDown={onKeyDown}
        onChange={(event) => {
          setValue(event.target.value);
          setOpen(true);
          setActive(0);
        }}
      />
      {expanded && (
        <div className="workspace-results">
          <div id={`${id}-list`} role="listbox" aria-label={text.results}>
            {groups.map(({ label, icon: Icon, items }) => (
              <div key={label} role="group" aria-label={label}>
                <div className="workspace-group" aria-hidden="true">
                  {label}
                </div>
                {items.map((item) => (
                  <a
                    key={item.key}
                    id={optionId(item.index)}
                    role="option"
                    tabIndex={-1}
                    href={item.href}
                    aria-selected={item.index === current}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setActive(item.index)}
                    onClick={finish}
                  >
                    <Icon aria-hidden="true" />
                    <span>{item.name}</span>
                    {item.detail && <small>{item.detail}</small>}
                  </a>
                ))}
              </div>
            ))}
          </div>
          {failed && <Hint error>{text.error}</Hint>}
          {!options.length && !failed && (
            <p className="hint" role="status">
              {loading ? S.home.loading : text.empty}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
