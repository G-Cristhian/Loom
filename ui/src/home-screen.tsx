import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bot,
  Calendar,
  ChartColumn,
  Check,
  CircleCheck,
  Folder,
  Layers,
  ListChecks,
  Play,
  SkipForward,
  SquareCheck,
  SquarePlay,
  TriangleAlert,
  User,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { SavedProject } from "../../src/projects/project.js";
import type { ScheduleRun, ScheduleStatus, ScheduleView } from "../../src/schedules/schedule.js";
import { scheduleSlots } from "../../src/schedules/slots.js";
import type { SessionSummary } from "../../src/sessions/session";
import type { WorkflowRun } from "../../src/workflows/workflow.js";
import { compareByCreatedAtThenName } from "../../src/saved-items.js";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import {
  NEW_AGENT_ROUTE,
  NEW_PROJECT_ROUTE,
  NEW_SESSION_ROUTE,
  projectPath,
  schedulePath,
  sessionContinuePath,
  sessionPath,
  workflowPath,
} from "./lib/hash-router";
import type { Visit } from "./lib/last-visit";
import {
  listScheduleRuns,
  listSchedules,
  onScheduleRunsChanged,
  onScheduleStatusChanged,
  runScheduleNow,
  scheduleStatus,
  skipNextScheduleRun,
} from "./lib/schedule-store";
import { DAY_MS, ago, dayLabel, daysFromToday } from "./lib/relative-time";
import { compareSessionSummaries, listSessions } from "./lib/session-store";
import { useSavedList } from "./lib/use-saved-list";
import {
  continueWorkflow,
  listWorkflowRuns,
  listWorkflows,
  onWorkflowRunChanged,
  stopWorkflow,
} from "./lib/workflow-store";
import type { SessionTurn } from "./sessions/use-session-events";
import { Hint } from "./shared";
import { countFormat, formatCost } from "./usage/usage-format";
import { summarizeUsage } from "./usage/usage-summary";

const text = S.home;
const PROJECTS = 5;
const SESSIONS = 5;
const FINISHED = 5;
const UPCOMING = 5;
const PROBLEMS = 5;
const PREVIEW_LENGTH = 200;
const WEEK_MS = 7 * DAY_MS;
type Tone = "ready" | "active" | "done" | "bad" | "muted";
type Turns = Record<string, SessionTurn>;

const compactFormat = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const withinWeek = (value: string) => Date.now() - Date.parse(value) < WEEK_MS;

const changedAt = (item: { createdAt: string; updatedAt?: string }) =>
  item.updatedAt ?? item.createdAt;
function sessionState(session: SessionSummary, turn?: SessionTurn): { label: string; tone: Tone } {
  if (turn?.running) return { label: text.inProgress, tone: "active" };
  if ((turn?.error && turn.error !== "busy") || session.runs.at(-1)?.failed)
    return { label: text.failed, tone: "bad" };
  return session.runs.length
    ? { label: text.completed, tone: "done" }
    : { label: text.inProgress, tone: "active" };
}

function useRecentSessions(turns: Turns) {
  const list = useSavedList(listSessions, compareSessionSummaries);
  const { reload } = list;
  const running = Object.keys(turns)
    .filter((id) => turns[id].running)
    .sort()
    .join(" ");
  const previous = useRef(running);
  useEffect(() => {
    if (previous.current === running) return;
    previous.current = running;
    reload();
  }, [running, reload]);
  return list;
}

function useRowActions() {
  const [busy, setBusy] = useState<readonly string[]>([]);
  const [error, setError] = useState("");
  async function run(row: string, action: () => Promise<string | undefined>, failure: string) {
    setError("");
    setBusy((current) => [...current, row]);
    try {
      setError((await action()) ?? "");
    } catch {
      setError(failure);
    } finally {
      setBusy((current) => current.filter((id) => id !== row));
    }
  }
  return { error, run, isBusy: (row: string) => busy.includes(row) };
}

function useEnabledSchedules() {
  const { items, loading, loadError } = useSavedList(listSchedules, compareByCreatedAtThenName);
  const [statuses, setStatuses] = useState<Record<string, ScheduleStatus>>();
  const [statusError, setStatusError] = useState(false);
  const reload = useRef(() => {});
  useEffect(() => {
    if (loading) return;
    let request = 0;
    const load = () => {
      const version = ++request;
      void Promise.allSettled(
        items
          .filter((item) => item.enabled)
          .map(async ({ id }) => [id, await scheduleStatus(id)] as const),
      ).then((results) => {
        if (version !== request) return;
        setStatuses(
          Object.fromEntries(
            results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
          ),
        );
        setStatusError(results.some((result) => result.status === "rejected"));
      });
    };
    reload.current = load;
    const offStatus = onScheduleStatusChanged(load);
    const offRuns = onScheduleRunsChanged(load);
    load();
    return () => {
      request = -1;
      reload.current = () => {};
      offStatus();
      offRuns();
    };
  }, [items, loading]);
  const upcoming = items
    .flatMap((schedule) => {
      const status = statuses?.[schedule.id];
      return status?.nextRun
        ? [
            {
              schedule,
              nextRun: status.nextRun,
              skipped: status.skippedRun === status.nextRun,
              running: status.running,
            },
          ]
        : [];
    })
    .sort((a, b) => a.nextRun.localeCompare(b.nextRun));
  const enabled = items.flatMap((schedule) =>
    schedule.enabled ? [{ schedule, status: statuses?.[schedule.id] }] : [],
  );
  return {
    enabled,
    upcoming,
    reload: () => reload.current(),
    loading: loading || !statuses,
    loadError: loadError || statusError,
  };
}

function runsLeftToday({ schedule, status }: { schedule: ScheduleView; status?: ScheduleStatus }) {
  const from = status?.skippedRun ? Date.parse(status.skippedRun) : Date.now();
  return scheduleSlots(schedule, from, new Date().setHours(23, 59, 0, 0));
}

function useRunHistory(schedules: ScheduleView[]) {
  const workflows = useSavedList(listWorkflows, compareByCreatedAtThenName);
  const [scheduleRuns, setScheduleRuns] = useState<Record<string, ScheduleRun[]>>({});
  const [workflowRuns, setWorkflowRuns] = useState<Record<string, WorkflowRun[]>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const scheduleIds = schedules.map(({ id }) => id).join(" ");
  const workflowIds = workflows.items.map(({ id }) => id).join(" ");
  useEffect(() => {
    const ids = scheduleIds.split(" ").filter(Boolean);
    const versions: Record<string, number> = {};
    let cancelled = false;
    const load = (id: string) => {
      const version = (versions[id] = (versions[id] ?? 0) + 1);
      const current = () => !cancelled && versions[id] === version;
      void listScheduleRuns(id)
        .then((runs) => {
          if (!current()) return;
          setScheduleRuns((known) => ({ ...known, [id]: runs }));
          setFailed((known) => ({ ...known, [`schedule ${id}`]: false }));
        })
        .catch(() => {
          if (current()) setFailed((known) => ({ ...known, [`schedule ${id}`]: true }));
        });
    };
    const off = onScheduleRunsChanged((id) => {
      if (ids.includes(id)) load(id);
    });
    ids.forEach(load);
    return () => {
      cancelled = true;
      off();
    };
  }, [scheduleIds]);
  useEffect(() => {
    let cancelled = false;
    const merge = (id: string, runs: WorkflowRun[]) =>
      setWorkflowRuns((known) => ({
        ...known,
        [id]: [
          ...new Map([...runs, ...(known[id] ?? [])].map((run) => [run.id, run])).values(),
        ].sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
      }));
    const off = onWorkflowRunChanged(({ workflowId, run }) => {
      setWorkflowRuns((known) => ({
        ...known,
        [workflowId]: [run, ...(known[workflowId] ?? []).filter(({ id }) => id !== run.id)],
      }));
    });
    for (const id of workflowIds.split(" ").filter(Boolean)) {
      void listWorkflowRuns(id)
        .then((runs) => {
          if (!cancelled) merge(id, runs);
        })
        .catch(() => {
          if (!cancelled) setFailed((known) => ({ ...known, [`workflow ${id}`]: true }));
        });
    }
    return () => {
      cancelled = true;
      off();
    };
  }, [workflowIds]);
  const pending = (kind: string, ids: string, known: object) =>
    ids.split(" ").some((id) => id && !(id in known) && !failed[`${kind} ${id}`]);
  const loading =
    workflows.loading ||
    pending("schedule", scheduleIds, scheduleRuns) ||
    pending("workflow", workflowIds, workflowRuns);
  return {
    scheduleRuns,
    workflowRuns,
    workflows: workflows.items,
    loading,
    loadError: workflows.loadError || Object.values(failed).some(Boolean),
  };
}

type RunHistory = ReturnType<typeof useRunHistory>;
const sessionsOfRuns = (runs: RunHistory) =>
  new Set<string | undefined>([
    ...Object.values(runs.scheduleRuns).flatMap((history) => history.map((run) => run.sessionId)),
    ...Object.values(runs.workflowRuns).flatMap((history) =>
      history.flatMap((run) => run.steps.map((step) => step.sessionId)),
    ),
  ]);

interface Finished {
  id: string;
  href: string;
  icon: LucideIcon;
  name: string;
  at: string;
}
function findFinished(
  sessions: SessionSummary[],
  turns: Turns,
  schedules: ScheduleView[],
  runs: RunHistory,
): Finished[] {
  const covered = sessionsOfRuns(runs);
  const saved = new Set(sessions.map(({ id }) => id));
  return [
    ...runs.workflows.flatMap(({ id, name }) =>
      (runs.workflowRuns[id] ?? [])
        .filter((run) => run.status === "done")
        .map((run) => ({
          id: `workflow ${id}`,
          href: workflowPath(id),
          icon: Workflow,
          name,
          at: run.finishedAt ?? run.startedAt,
        })),
    ),
    ...schedules.flatMap(({ id, name }) =>
      (runs.scheduleRuns[id] ?? [])
        .filter((run) => run.status === "ran")
        .map((run) => ({
          id: `schedule ${id}`,
          icon: Calendar,
          name,
          at: run.finishedAt ?? run.startedAt,
          href:
            run.sessionId && saved.has(run.sessionId)
              ? sessionPath(run.sessionId)
              : schedulePath(id),
        })),
    ),
    ...sessions
      .filter(
        (session) =>
          !covered.has(session.id) && sessionState(session, turns[session.id]).tone === "done",
      )
      .map((session) => {
        const { started, durationMs } = session.runs.at(-1)!;
        return {
          id: `session ${session.id}`,
          href: sessionPath(session.id),
          icon: SquarePlay,
          name: session.title,
          at:
            durationMs === undefined
              ? session.updatedAt
              : new Date(Date.parse(started) + durationMs).toISOString(),
        };
      }),
  ].sort((a, b) => b.at.localeCompare(a.at));
}

interface Problem {
  id: string;
  href: string;
  icon: LucideIcon;
  name: string;
  label: string;
  tone: Tone;
  details: string;
  at?: string;
  paused?: { workflowId: string; runId: string };
  retry?: { scheduleId: string; running: boolean };
}
function findProblems(
  sessions: SessionSummary[],
  turns: Turns,
  schedules: ReturnType<typeof useEnabledSchedules>["enabled"],
  runs: RunHistory,
): Problem[] {
  const labels = text.attention;
  const waiting: Problem[] = [];
  const failures: (Problem & { at: string })[] = [];
  const covered = sessionsOfRuns(runs);
  for (const workflow of runs.workflows) {
    const run = runs.workflowRuns[workflow.id]?.[0];
    if (!run) continue;
    const row = {
      id: `workflow ${workflow.id}`,
      href: workflowPath(workflow.id),
      icon: Workflow,
      name: workflow.name,
      at: run.finishedAt ?? run.startedAt,
    };
    if (run.status === "paused")
      waiting.push({
        ...row,
        label: labels.workflowPaused,
        tone: "active",
        paused: { workflowId: workflow.id, runId: run.id },
        details:
          run.steps
            .filter((step) => step.status === "done")
            .at(-1)
            ?.response?.replace(/\s+/g, " ")
            .trim()
            .slice(0, PREVIEW_LENGTH) || labels.reviewStep,
      });
    if (run.status === "failed" && withinWeek(row.at)) {
      const steps = run.steps.filter((step) => step.status === "failed");
      failures.push({
        ...row,
        label: labels.workflowFailed,
        tone: "bad",
        details: steps.find((step) => step.error)?.error ?? labels.noDetails,
      });
    }
  }
  for (const { schedule, status } of schedules) {
    const row = {
      href: schedulePath(schedule.id),
      icon: Calendar,
      name: schedule.name,
      tone: "bad" as const,
    };
    if (status?.watchError)
      waiting.push({
        ...row,
        id: `watch ${schedule.id}`,
        label: labels.watchFailed,
        details: status.watchError,
      });
    const run = runs.scheduleRuns[schedule.id]?.find(({ status: result }) => result !== "skipped");
    const undelivered = run?.outputError ?? run?.webhookError;
    if (!run || (run.status !== "failed" && !undelivered)) continue;
    const at = run.finishedAt ?? run.startedAt;
    if (!withinWeek(at)) continue;
    failures.push({
      ...row,
      id: `schedule ${schedule.id}`,
      at,
      label: run.status === "failed" ? labels.scheduleFailed : labels.outputFailed,
      details: (run.status === "failed" ? run.error : undelivered) ?? labels.noDetails,
      ...(run.status === "failed" && schedule.trigger.kind !== "watch"
        ? { retry: { scheduleId: schedule.id, running: !!status?.running } }
        : {}),
    });
  }
  for (const session of sessions) {
    if (
      covered.has(session.id) ||
      !withinWeek(session.updatedAt) ||
      sessionState(session, turns[session.id]).tone !== "bad"
    )
      continue;
    failures.push({
      id: `session ${session.id}`,
      href: sessionPath(session.id),
      icon: SquarePlay,
      name: session.title,
      at: session.updatedAt,
      label: labels.sessionFailed,
      tone: "bad",
      details: labels.withAgent(session.agentName),
    });
  }
  return [...waiting, ...failures.sort((a, b) => b.at.localeCompare(a.at))];
}

export function useProblems(turns: Turns) {
  const sessions = useRecentSessions(turns);
  const schedules = useEnabledSchedules();
  const runs = useRunHistory(schedules.enabled.map(({ schedule }) => schedule));
  const loading = sessions.loading || schedules.loading || runs.loading;
  return {
    problems: loading ? [] : findProblems(sessions.items, turns, schedules.enabled, runs),
    loading,
    loadError: sessions.loadError || schedules.loadError || runs.loadError,
  };
}

export function HomeGreeting({ name }: { name?: string }) {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? text.morning : hour < 18 ? text.afternoon : text.evening;
  const firstName = name?.trim().split(/\s+/)[0];
  return (
    <div className="home-greeting">
      <h1>{firstName ? text.greeting(greeting, firstName) : greeting}</h1>
      <p>{text.intro}</p>
    </div>
  );
}

function StatusPill({ label, tone }: { label: string; tone: Tone }) {
  return (
    <span className="home-status" data-tone={tone}>
      {tone === "done" && <Check aria-hidden="true" />}
      {label}
    </span>
  );
}

function Stat({
  label,
  value,
  icon: Icon,
  badge,
  note,
}: {
  label: ReactNode;
  value: string | number;
  icon: LucideIcon;
  badge?: ReactNode;
  note: string;
}) {
  return (
    <div className="home-stat">
      <span className="home-stat-icon">
        <Icon aria-hidden="true" />
      </span>
      <dt>{label}</dt>
      <dd className="home-stat-value">{value}</dd>
      <dd className="home-stat-note">
        {badge && <span className="home-pill">{badge}</span>}
        <span>{note}</span>
      </dd>
    </div>
  );
}
function Change({ value }: { value: number }) {
  return (
    <>
      {value > 0 ? <ArrowUp aria-hidden="true" /> : value < 0 && <ArrowDown aria-hidden="true" />}
      {value > 0 ? `+${value}` : value}
    </>
  );
}

function Panel({
  label,
  title,
  icon: Icon,
  action,
  urgent = false,
  wide = urgent,
  children,
}: {
  label: string;
  title: ReactNode;
  icon: LucideIcon;
  action?: ReactNode;
  urgent?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className={wide ? "home-wide" : undefined}>
      <Card className={urgent ? "home-panel home-attention" : "home-panel"}>
        <div className="home-panel-head">
          <Icon aria-hidden="true" />
          <h2>{title}</h2>
          {action}
        </div>
        {children}
      </Card>
    </section>
  );
}
function MoreLink({ href, children }: { href: string; children: string }) {
  return (
    <Button asChild variant="ghost" size="sm">
      <a href={href}>
        {children}
        <ArrowRight aria-hidden="true" />
      </a>
    </Button>
  );
}

interface Row {
  id: string;
  href: string;
  icon: LucideIcon;
  cells: [string, ...ReactNode[]];
}
function RowActions({ children }: { children: ReactNode }) {
  return <div className="home-actions">{children}</div>;
}

function GetStarted({ hasAgent, hasProject }: { hasAgent: boolean; hasProject: boolean }) {
  const steps = [
    { label: text.start.agent, hint: text.start.agentHint, href: NEW_AGENT_ROUTE, done: hasAgent },
    {
      label: text.start.project,
      hint: text.start.projectHint,
      href: NEW_PROJECT_ROUTE,
      done: hasProject,
    },
    {
      label: text.start.session,
      hint: text.start.sessionHint,
      href: NEW_SESSION_ROUTE,
      done: false,
    },
  ];
  const next = steps.findIndex(({ done }) => !done);
  return (
    <Panel label={text.start.title} title={text.start.title} icon={ListChecks} wide>
      <Hint>{text.start.hint}</Hint>
      <ol className="home-steps">
        {steps.map(({ label, hint, href, done }, index) => (
          <li key={href}>
            <h3>
              {done ? (
                label
              ) : (
                <Button asChild size="sm" variant={index === next ? "default" : "outline"}>
                  <a href={href}>{label}</a>
                </Button>
              )}
            </h3>
            <Hint>{hint}</Hint>
            {done && <StatusPill label={text.start.done} tone="done" />}
          </li>
        ))}
      </ol>
    </Panel>
  );
}

function PanelTable({
  columns,
  widths,
  rows,
  empty,
  hideHead = false,
}: {
  columns: string[];
  widths?: number[];
  rows: Row[];
  empty: string;
  hideHead?: boolean;
}) {
  if (!rows.length) return <Hint className="home-empty">{empty}</Hint>;
  return (
    <table className="home-table" data-fit={!widths || undefined}>
      {widths && (
        <colgroup>
          {widths.map((width, index) => (
            <col key={columns[index]} style={{ width: `${width}%` }} />
          ))}
        </colgroup>
      )}
      <thead className={hideHead ? "sr-only" : undefined}>
        <tr>
          {columns.map((column) => (
            <th key={column} scope="col">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ id, href, icon: Icon, cells }) => (
          <tr key={id}>
            {cells.map((cell, index) => (
              <td key={columns[index]} title={typeof cell === "string" ? cell : undefined}>
                {index === 0 ? (
                  <>
                    <Icon aria-hidden="true" />
                    <a href={href}>{cell}</a>
                  </>
                ) : (
                  cell
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function HomeScreen({
  agents,
  projects,
  turns,
  visit,
  ready,
}: {
  agents: SavedAgent[];
  projects: SavedProject[];
  turns: Turns;
  visit: Visit;
  ready: boolean;
}) {
  const sessions = useRecentSessions(turns);
  const schedules = useEnabledSchedules();
  const enabledSchedules = schedules.enabled.map(({ schedule }) => schedule);
  const runs = useRunHistory(enabledSchedules);
  const attentionActions = useRowActions();
  const scheduleActions = useRowActions();
  const problems = findProblems(sessions.items, turns, schedules.enabled, runs);
  const running = (session: SessionSummary) => !!turns[session.id]?.running;
  const working = new Set(sessions.items.filter(running).map((session) => session.agentId));
  const workingCount = agents.filter((agent) => working.has(agent.id)).length;
  const sessionsKnown = !sessions.loadError && (!sessions.loading || sessions.items.length > 0);
  const schedulesKnown = !schedules.loadError && !schedules.loading;
  const firstRun = ready && sessionsKnown && !sessions.items.length;
  const recentSessions = [...sessions.items]
    .sort((a, b) => Number(running(b)) - Number(running(a)))
    .slice(0, SESSIONS);

  const finished = findFinished(sessions.items, turns, enabledSchedules, runs);
  const finishedKnown = sessionsKnown && schedulesKnown && !runs.loadError;
  const finishedOn = (day: number) =>
    finished.filter(({ at }) => daysFromToday(new Date(at)) === day);
  const finishedToday = finishedOn(0).length;
  const finishedByNowYesterday = finishedOn(-1).filter(
    ({ at }) => Date.now() - Date.parse(at) >= DAY_MS,
  ).length;
  const { since, started } = visit;
  const whileAway = ({ at }: Finished) =>
    since !== undefined && Date.parse(at) > since && Date.parse(at) <= started;
  const latestFinished = finished
    .filter(({ id }, index) => finished.findIndex((item) => item.id === id) === index)
    .slice(0, FINISHED);

  const usage = summarizeUsage(sessions.items, "week", Date.now(), agents, projects);
  const tokens = usage.totals.tokensIn + usage.totals.tokensOut;
  const usageKnown = sessionsKnown && (tokens > 0 || !usage.missingUsage);
  const cost = usage.totals.estimatedCost;

  const runsToday = schedules.enabled.map(runsLeftToday);
  const runsLeft = runsToday.reduce((sum, { count }) => sum + count, 0);
  const nextToday = Math.min(...runsToday.flatMap(({ first }) => first ?? []));

  const projectActiveAt = (project: SavedProject) =>
    sessions.items.reduce(
      (latestAt, session) =>
        session.projectId === project.id && session.updatedAt > latestAt
          ? session.updatedAt
          : latestAt,
      changedAt(project),
    );
  const latestProjects = [...projects]
    .sort((a, b) => projectActiveAt(b).localeCompare(projectActiveAt(a)))
    .slice(0, PROJECTS);

  const { controls } = S.schedules;
  const actionLabel = text.actions.label;
  const runNow = (actions: ReturnType<typeof useRowActions>, id: string) =>
    void actions.run(
      id,
      async () => {
        const result = await runScheduleNow(id);
        schedules.reload();
        return result.ok ? undefined : controls[result.reason];
      },
      controls.runError,
    );
  const skipNext = (id: string, slot: string) =>
    void scheduleActions.run(
      id,
      async () => {
        const result = await skipNextScheduleRun(id, slot);
        schedules.reload();
        return result.ok
          ? undefined
          : result.reason === "notRunning"
            ? controls.skipError
            : controls[result.reason];
      },
      controls.skipError,
    );
  const review = (
    row: string,
    { workflowId, runId }: NonNullable<Problem["paused"]>,
    resume: boolean,
  ) =>
    void attentionActions.run(
      row,
      async () => {
        const result = await (resume ? continueWorkflow : stopWorkflow)(workflowId, runId);
        return result.ok ? undefined : S.workflows.runReasons[result.reason];
      },
      S.workflows.reviewError,
    );
  const problemActions = ({ id, name, paused, retry }: Problem) =>
    paused ? (
      <RowActions>
        <Button
          size="sm"
          disabled={attentionActions.isBusy(id)}
          aria-label={actionLabel(text.actions.continue, name)}
          onClick={() => review(id, paused, true)}
        >
          {text.actions.continue}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={attentionActions.isBusy(id)}
          aria-label={actionLabel(text.actions.stop, name)}
          onClick={() => review(id, paused, false)}
        >
          {text.actions.stop}
        </Button>
      </RowActions>
    ) : (
      retry && (
        <RowActions>
          <Button
            size="sm"
            variant="outline"
            disabled={retry.running || attentionActions.isBusy(retry.scheduleId)}
            aria-label={actionLabel(text.actions.runNow, name)}
            onClick={() => runNow(attentionActions, retry.scheduleId)}
          >
            {retry.running ? controls.running : text.actions.runNow}
          </Button>
        </RowActions>
      )
    );

  const days: { label: string; runs: typeof schedules.upcoming }[] = [];
  for (const run of schedules.upcoming.slice(0, UPCOMING)) {
    const label = dayLabel(run.nextRun);
    if (days.at(-1)?.label === label) days.at(-1)!.runs.push(run);
    else days.push({ label, runs: [run] });
  }
  const task = ({ name, agentId }: ScheduleView) => {
    const agent = agents.find((item) => item.id === agentId);
    return agent ? text.taskWithAgent(name, agent.identity.name) : name;
  };

  return (
    <div className="home-screen">
      {(problems.length > 0 || runs.loadError || attentionActions.error) && (
        <Panel
          label={text.attention.title}
          icon={TriangleAlert}
          urgent
          title={
            problems.length
              ? text.counted(text.attention.title, problems.length)
              : text.attention.title
          }
        >
          {problems.length > 0 && (
            <PanelTable
              widths={[21, 43, 12, 24]}
              hideHead
              empty=""
              columns={[
                text.attention.item,
                text.attention.problem,
                text.attention.when,
                text.columns.actions,
              ]}
              rows={problems.slice(0, PROBLEMS).map((problem) => ({
                id: problem.id,
                href: problem.href,
                icon: problem.icon,
                cells: [
                  problem.name,
                  <div className="home-problem">
                    <StatusPill label={problem.label} tone={problem.tone} />
                    <span title={problem.details}>{problem.details}</span>
                  </div>,
                  problem.at ? ago(problem.at) : text.attention.now,
                  problemActions(problem),
                ],
              }))}
            />
          )}
          {problems.length > PROBLEMS && (
            <Hint>{text.attention.more(problems.length - PROBLEMS)}</Hint>
          )}
          {attentionActions.error && <Hint error>{attentionActions.error}</Hint>}
          {runs.loadError && <Hint error>{text.attention.loadError}</Hint>}
        </Panel>
      )}

      {firstRun ? (
        <GetStarted hasAgent={agents.length > 0} hasProject={projects.length > 0} />
      ) : (
        <section aria-label={text.overview} className="home-wide">
          <Card className="home-stats">
            <dl>
              <Stat
                label={text.stats.working}
                icon={Bot}
                value={workingCount}
                badge={text.stats.countOf(workingCount, agents.length)}
                note={text.stats.workingNote}
              />
              <Stat
                label={text.stats.finished}
                icon={CircleCheck}
                value={finishedKnown ? finishedToday : text.stats.unavailable}
                badge={finishedKnown && <Change value={finishedToday - finishedByNowYesterday} />}
                note={text.stats.finishedNote}
              />
              <Stat
                label={text.stats.scheduled}
                icon={SquareCheck}
                value={schedulesKnown ? runsLeft : text.stats.unavailable}
                badge={schedulesKnown && runsLeft > 0 && timeFormat.format(new Date(nextToday))}
                note={
                  schedulesKnown && !runsLeft ? text.stats.scheduledNone : text.stats.scheduledNote
                }
              />
              <Stat
                label={
                  <a href="#/usage" title={usageKnown ? countFormat.format(tokens) : undefined}>
                    {text.stats.usage}
                  </a>
                }
                icon={ChartColumn}
                value={usageKnown ? compactFormat.format(tokens) : text.stats.unavailable}
                badge={
                  usageKnown &&
                  (cost !== undefined && usage.missingPrice
                    ? text.stats.usageAtLeast(formatCost(cost))
                    : formatCost(cost))
                }
                note={usageKnown ? text.stats.usageNote : text.stats.usageNone}
              />
            </dl>
          </Card>
        </section>
      )}

      {(!firstRun || projects.length > 0) && (
        <Panel label={text.yourWork} title={text.yourWork} icon={Layers}>
          {!firstRun && (
            <section aria-label={text.recentSessions}>
              <div className="home-bar">
                <h3>
                  <a href="#/sessions">{text.recentSessions}</a>
                </h3>
              </div>
              {sessions.loadError ? (
                <Hint error>{text.sessionsError}</Hint>
              ) : (
                <PanelTable
                  hideHead
                  empty={sessions.loading ? text.loading : text.noSessions}
                  columns={[
                    text.columns.session,
                    text.columns.agent,
                    text.columns.status,
                    text.columns.updated,
                    text.columns.actions,
                  ]}
                  rows={recentSessions.map((session) => ({
                    id: session.id,
                    href: sessionPath(session.id),
                    icon: SquarePlay,
                    cells: [
                      session.title,
                      <>
                        <Bot aria-hidden="true" />
                        {session.agentName}
                      </>,
                      <StatusPill {...sessionState(session, turns[session.id])} />,
                      ago(session.updatedAt),
                      !running(session) && session.runs.some((run) => !run.failed) && (
                        <RowActions>
                          <Button asChild variant="ghost" size="sm">
                            <a
                              href={sessionContinuePath(session.id)}
                              aria-label={actionLabel(text.actions.continue, session.title)}
                            >
                              {text.actions.continue}
                            </a>
                          </Button>
                        </RowActions>
                      ),
                    ],
                  }))}
                />
              )}
            </section>
          )}
          <section aria-label={S.nav.projects}>
            <div className="home-bar">
              <h3>
                <a href="#/projects">{text.counted(S.nav.projects, projects.length)}</a>
              </h3>
            </div>
            <PanelTable
              hideHead
              empty={text.noProjects}
              columns={[
                text.columns.project,
                text.columns.type,
                text.columns.agents,
                text.columns.sessions,
                text.columns.updated,
              ]}
              rows={latestProjects.map((project) => ({
                id: project.id,
                href: projectPath(project.id),
                icon: Folder,
                cells: [
                  project.name,
                  <span className="home-pill">{S.types[project.type]}</span>,
                  <>
                    <User aria-hidden="true" />
                    {text.agentCount(project.agents.length)}
                  </>,
                  sessionsKnown
                    ? text.sessionCount(
                        sessions.items.filter((session) => session.projectId === project.id).length,
                      )
                    : text.stats.unavailable,
                  sessionsKnown
                    ? text.active(ago(projectActiveAt(project)))
                    : text.updated(ago(changedAt(project))),
                ],
              }))}
            />
          </section>
        </Panel>
      )}

      {(!firstRun || days.length > 0 || schedules.loadError) && (
        <div className="home-side">
          <Panel
            label={text.comingUp}
            title={text.comingUp}
            icon={Calendar}
            action={<MoreLink href="#/schedules">{text.viewSchedule}</MoreLink>}
          >
            {schedules.loadError && <Hint error>{text.schedulesError}</Hint>}
            {scheduleActions.error && <Hint error>{scheduleActions.error}</Hint>}
            {!days.length && !schedules.loadError && (
              <Hint className="home-empty">
                {schedules.loading ? text.loading : text.noSchedules}
              </Hint>
            )}
            {days.map(({ label, runs }) => (
              <div key={label} className="home-day" data-today={label === text.today || undefined}>
                <h3 className="home-pill">{label}</h3>
                <ul>
                  {runs.map(({ schedule, nextRun, skipped, running: runningNow }) => (
                    <li key={schedule.id}>
                      <time dateTime={nextRun}>{timeFormat.format(new Date(nextRun))}</time>
                      <a href={schedulePath(schedule.id)}>{task(schedule)}</a>
                      {skipped && <StatusPill label={text.skipped} tone="muted" />}
                      <RowActions>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          disabled={runningNow || scheduleActions.isBusy(schedule.id)}
                          title={runningNow ? controls.running : text.actions.runNow}
                          aria-label={actionLabel(
                            runningNow ? controls.running : text.actions.runNow,
                            schedule.name,
                          )}
                          onClick={() => runNow(scheduleActions, schedule.id)}
                        >
                          <Play aria-hidden="true" />
                        </Button>
                        {!skipped && (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            disabled={scheduleActions.isBusy(schedule.id)}
                            title={text.actions.skip}
                            aria-label={actionLabel(text.actions.skip, schedule.name)}
                            onClick={() => skipNext(schedule.id, nextRun)}
                          >
                            <SkipForward aria-hidden="true" />
                          </Button>
                        )}
                      </RowActions>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </Panel>

          {!firstRun && (
            <Panel
              label={text.recentlyFinished.title}
              title={text.recentlyFinished.title}
              icon={CircleCheck}
            >
              {finishedKnown && since !== undefined && (
                <Hint>
                  {text.recentlyFinished.since(
                    ago(new Date(since).toISOString()),
                    finished.filter(whileAway).length,
                  )}
                </Hint>
              )}
              <PanelTable
                hideHead
                empty={
                  finishedKnown
                    ? text.recentlyFinished.empty
                    : sessions.loading || schedules.loading
                      ? text.loading
                      : text.stats.unavailable
                }
                columns={[text.columns.task, text.columns.finished]}
                rows={latestFinished.map((item) => ({
                  id: item.id,
                  href: item.href,
                  icon: item.icon,
                  cells: [
                    item.name,
                    <>
                      {whileAway(item) && (
                        <StatusPill label={text.recentlyFinished.new} tone="active" />
                      )}{" "}
                      {ago(item.at)}
                    </>,
                  ],
                }))}
              />
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}
