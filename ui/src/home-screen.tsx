import { useEffect, useRef, useState, type ReactNode } from "react";
import { BookOpen, Bot, Calendar, Clock, Folder, MessageSquare, Plus, SquarePlay, Users, type LucideIcon } from "lucide-react";
import { BACKENDS } from "../../src/agents/agent-data.js";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { SavedProfile } from "../../src/profile/profile";
import type { SavedProject } from "../../src/projects/project.js";
import type { ScheduleStatus, ScheduleView } from "../../src/schedules/schedule.js";
import type { SessionSummary } from "../../src/sessions/session";
import type { SavedTeam } from "../../src/teams/team.js";
import { compareByCreatedAtThenName } from "../../src/saved-items.js";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { agentPath, NEW_AGENT_ROUTE, NEW_PROJECT_ROUTE, NEW_TEAM_ROUTE, projectPath, schedulePath, sessionPath, teamPath } from "./lib/hash-router";
import { listSchedules, onScheduleRunsChanged, onScheduleStatusChanged, scheduleStatus } from "./lib/schedule-store";
import { listSessions } from "./lib/session-store";
import { useSavedList } from "./lib/use-saved-list";
import type { SessionTurn } from "./sessions/use-session-events";
import { Hint } from "./shared";

const text = S.home;
const ROWS = 3;
type Tone = "good" | "active" | "bad" | "muted";
type Turns = Record<string, SessionTurn>;

const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayYearFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** Whole local calendar days from today; rounding absorbs daylight-saving changes. */
function daysFromToday(date: Date): number {
  const today = new Date();
  return Math.round((new Date(date).setHours(0, 0, 0, 0) - today.setHours(0, 0, 0, 0)) / 86_400_000);
}
function dayLabel(value: string): string {
  const date = new Date(value);
  const days = daysFromToday(date);
  if (days === 0) return text.today;
  if (days === -1) return text.yesterday;
  if (days === 1) return text.tomorrow;
  return (date.getFullYear() === new Date().getFullYear() ? dayFormat : dayYearFormat).format(date);
}
function runTime(value: string): string {
  const date = new Date(value);
  const time = timeFormat.format(date);
  return daysFromToday(date) === 0 ? time : text.dayAndTime(dayLabel(value), time);
}

const changedAt = (item: { createdAt: string; updatedAt?: string }) => item.updatedAt ?? item.createdAt;
function latest<T extends { createdAt: string; updatedAt?: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => changedAt(b).localeCompare(changedAt(a))).slice(0, ROWS);
}
const compareSessions = (a: SessionSummary, b: SessionSummary) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

function sessionState(session: SessionSummary, turn?: SessionTurn): { label: string; tone: Tone } {
  if (turn?.running) return { label: text.inProgress, tone: "active" };
  if ((turn?.error && turn.error !== "busy") || session.runs.at(-1)?.failed) return { label: text.failed, tone: "bad" };
  // A session without a finished run is still waiting for its first reply.
  return session.runs.length ? { label: text.completed, tone: "good" } : { label: text.inProgress, tone: "active" };
}

function useRecentSessions(turns: Turns) {
  const list = useSavedList(listSessions, compareSessions);
  const { reload } = list;
  const running = Object.keys(turns).filter((id) => turns[id].running).sort().join(" ");
  const previous = useRef(running);
  useEffect(() => {
    if (previous.current === running) return;
    previous.current = running;
    reload();
  }, [running, reload]);
  return list;
}

/** Enabled schedules with a known next run, soonest first. Folder watches have no set time. */
function useUpcomingSchedules() {
  const { items, loading, loadError } = useSavedList(listSchedules, compareByCreatedAtThenName);
  const [statuses, setStatuses] = useState<Record<string, ScheduleStatus>>();
  const [statusError, setStatusError] = useState(false);
  useEffect(() => {
    if (loading) return;
    let request = 0;
    const load = () => {
      const version = ++request;
      const timed = items.filter((item) => item.enabled && item.trigger.kind !== "watch");
      void Promise.allSettled(timed.map(async ({ id }) => [id, await scheduleStatus(id)] as const)).then((results) => {
        if (version !== request) return;
        setStatuses(Object.fromEntries(results.flatMap((result) => result.status === "fulfilled" ? [result.value] : [])));
        setStatusError(results.some((result) => result.status === "rejected"));
      });
    };
    const offStatus = onScheduleStatusChanged(load);
    const offRuns = onScheduleRunsChanged(load);
    load();
    return () => { request = -1; offStatus(); offRuns(); };
  }, [items, loading]);
  const upcoming = items.flatMap((schedule) => {
    const status = statuses?.[schedule.id];
    return status?.nextRun ? [{ schedule, nextRun: status.nextRun, skipped: status.skippedRun === status.nextRun }] : [];
  }).sort((a, b) => a.nextRun.localeCompare(b.nextRun)).slice(0, ROWS);
  return { upcoming, loading: loading || !statuses, loadError: loadError || statusError };
}

function StatusPill({ label, tone }: { label: string; tone: Tone }) {
  return <span className="home-status" data-tone={tone}>{label}</span>;
}

function Panel({ id, title, icon: Icon, create, viewAll, wide = false, children }: {
  id: string; title: string; icon: LucideIcon; wide?: boolean; children: ReactNode;
  create?: { href: string; label: string }; viewAll?: { href: string; label: string };
}) {
  return <section aria-labelledby={id} className={wide ? "home-wide" : undefined}>
    <Card className="home-panel">
      <div className="home-panel-head">
        <Icon aria-hidden="true" />
        <h2 id={id}>{title}</h2>
        {create && <Button asChild size="sm"><a href={create.href}><Plus aria-hidden="true" />{create.label}</a></Button>}
        {viewAll && <Button asChild variant="ghost" size="sm"><a href={viewAll.href} aria-label={viewAll.label}>{text.viewAll}</a></Button>}
      </div>
      {children}
    </Card>
  </section>;
}

interface Row { id: string; href: string; icon: LucideIcon; cells: [string, ...ReactNode[]] }
/** The first cell names the row and links the whole row, unless linkCell says otherwise. */
function PanelTable({ columns, rows, empty, linkCell = 0 }: { columns: string[]; rows: Row[]; empty: string; linkCell?: number }) {
  if (!rows.length) return <Hint className="home-empty">{empty}</Hint>;
  return <table className="home-table">
    <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
    <tbody>{rows.map(({ id, href, icon: Icon, cells }) => <tr key={id}>
      {cells.map((cell, index) => <td key={columns[index]} title={typeof cell === "string" ? cell : undefined}>
        {index === 0 && <Icon aria-hidden="true" />}
        {index === linkCell ? <a href={href}>{cell}</a> : cell}
      </td>)}
    </tr>)}</tbody>
  </table>;
}

export function HomeScreen({ profile, agents, projects, teams, turns }: {
  profile?: SavedProfile; agents: SavedAgent[]; projects: SavedProject[]; teams: SavedTeam[]; turns: Turns;
}) {
  const sessions = useRecentSessions(turns);
  const schedules = useUpcomingSchedules();
  const firstName = profile?.displayName?.trim().split(/\s+/)[0];
  const working = new Set(sessions.items.filter((session) => turns[session.id]?.running).map((session) => session.agentId));
  const task = ({ name, agentId }: ScheduleView) => {
    const agent = agents.find((item) => item.id === agentId);
    return agent ? text.taskWithAgent(name, agent.identity.name) : name;
  };

  return <div className="home-screen">
    <Card className="home-welcome">
      <h1>{firstName ? text.greeting(firstName) : text.welcome}</h1>
      <p>{text.intro}</p>
    </Card>
    <Panel id="home-agents-title" title={S.nav.agentLibrary} icon={BookOpen}
      create={{ href: NEW_AGENT_ROUTE, label: text.newAgent }} viewAll={{ href: "#/agents", label: text.viewAllAgents }}>
      <PanelTable columns={[text.columns.agent, text.columns.role, text.columns.model, text.columns.status]} empty={text.noAgents}
        rows={latest(agents).map((agent) => ({ id: agent.id, href: agentPath(agent.id), icon: Bot, cells: [
          agent.identity.name, agent.identity.role || S.library.noRole, BACKENDS[agent.backend.id].label,
          working.has(agent.id) ? <StatusPill label={text.working} tone="active" /> : <StatusPill label={text.ready} tone="good" />,
        ] }))} />
    </Panel>
    <Panel id="home-projects-title" title={S.nav.projects} icon={Folder}
      create={{ href: NEW_PROJECT_ROUTE, label: text.newProject }} viewAll={{ href: "#/projects", label: text.viewAllProjects }}>
      <PanelTable columns={[text.columns.project, text.columns.type, text.columns.agents, text.columns.updated]} empty={text.noProjects}
        rows={latest(projects).map((project) => ({ id: project.id, href: projectPath(project.id), icon: Folder, cells: [
          project.name, S.types[project.type], String(project.agents.length), dayLabel(changedAt(project)),
        ] }))} />
    </Panel>
    <Panel id="home-sessions-title" title={text.recentSessions} icon={MessageSquare}
      viewAll={{ href: "#/sessions", label: text.viewAllSessions }}>
      {sessions.loadError ? <Hint error>{text.sessionsError}</Hint>
        : <PanelTable columns={[text.columns.session, text.columns.agent, text.columns.status]}
          empty={sessions.loading ? text.loading : text.noSessions}
          rows={sessions.items.slice(0, ROWS).map((session) => ({ id: session.id, href: sessionPath(session.id), icon: SquarePlay, cells: [
            session.title, session.agentName, <StatusPill {...sessionState(session, turns[session.id])} />,
          ] }))} />}
    </Panel>
    <Panel id="home-teams-title" title={S.nav.teams} icon={Users}
      create={{ href: NEW_TEAM_ROUTE, label: text.newTeam }} viewAll={{ href: "#/teams", label: text.viewAllTeams }}>
      <PanelTable columns={[text.columns.team, text.columns.members, text.columns.focus]} empty={text.noTeams}
        rows={latest(teams).map((team) => ({ id: team.id, href: teamPath(team.id), icon: Users, cells: [
          team.name, String(team.members.length), S.types[team.type],
        ] }))} />
    </Panel>
    <Panel id="home-schedules-title" title={text.upcomingSchedules} icon={Calendar} wide>
      {schedules.loadError && <Hint error>{text.schedulesError}</Hint>}
      {(!schedules.loadError || schedules.upcoming.length > 0) && <PanelTable linkCell={1}
        columns={[text.columns.time, text.columns.task, text.columns.status]}
        empty={schedules.loading ? text.loading : text.noSchedules}
        rows={schedules.upcoming.map(({ schedule, nextRun, skipped }) => ({ id: schedule.id, href: schedulePath(schedule.id), icon: Clock, cells: [
          runTime(nextRun), task(schedule),
          skipped ? <StatusPill label={text.skipped} tone="muted" /> : <StatusPill label={text.enabled} tone="good" />,
        ] }))} />}
    </Panel>
  </div>;
}
