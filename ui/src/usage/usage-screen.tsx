import { ChartColumn } from "lucide-react";
import { ScreenHeading } from "../screen-layout";
import { useEffect, useId, useMemo, useState } from "react";
import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { EmptyState, Hint, RetryHint } from "../shared";
import { agentPath, projectPath } from "../lib/hash-router";
import { listSessions } from "../lib/session-store";
import { summarizeUsage, type UsagePeriod, type UsageRow } from "./usage-summary";
import { forecastUsage } from "./usage-forecast";
import { UsageForecastCard } from "./usage-forecast-card";
import { summarizePerformance } from "./usage-performance";
import { UsagePerformanceTable } from "./usage-performance-table";
import { countFormat, formatCost } from "./usage-format";
import { UsageRowName, type RowHref } from "./usage-row-name";

const text = S.usage;
const periods = Object.keys(text.periods) as UsagePeriod[];

function UsageTable({ title, rows, href }: { title: string; rows: UsageRow[]; href: RowHref }) {
  const titleId = useId();
  return (
    <section>
      <Card className="panel">
        <h2 id={titleId}>{title}</h2>
        <div className="overflow-x-auto">
          <table className="profile-table tabular-nums" aria-labelledby={titleId}>
            <thead>
              <tr>
                {[text.name, text.sessions, text.tokensIn, text.tokensOut, text.estimatedCost].map(
                  (label) => (
                    <th key={label} scope="col" className="whitespace-nowrap">
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <UsageRowName name={row.name} href={href(row.id)} />
                  <td>{countFormat.format(row.sessions)}</td>
                  <td>{countFormat.format(row.tokensIn)}</td>
                  <td>{countFormat.format(row.tokensOut)}</td>
                  <td className="whitespace-nowrap">{formatCost(row.estimatedCost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </section>
  );
}

export function UsageScreen({
  agents,
  projects,
  loadingResources,
  resourcesError,
  onRetryResources,
}: {
  agents: SavedAgent[];
  projects: SavedProject[];
  loadingResources: boolean;
  resourcesError: boolean;
  onRetryResources: () => void;
}) {
  const [period, setPeriod] = useState<UsagePeriod>("month");
  const [sessions, setSessions] = useState<Awaited<ReturnType<typeof listSessions>>>();
  const [now, setNow] = useState(Date.now);
  const [initialLoading, setInitialLoading] = useState(true);
  const [pending, setPending] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setPending(true);
    void listSessions()
      .then((saved) => {
        if (!cancelled) {
          setSessions(saved);
          setNow(Date.now());
          setLoadError(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      })
      .finally(() => {
        if (!cancelled) setPending(false);
      });
    return () => {
      cancelled = true;
    };
  }, [retry]);
  useEffect(() => {
    if (!pending && !loadingResources) setInitialLoading(false);
  }, [pending, loadingResources]);
  const summary = useMemo(
    () =>
      sessions && !loadingResources && !resourcesError
        ? summarizeUsage(sessions, period, now, agents, projects)
        : undefined,
    [sessions, period, now, agents, projects, loadingResources, resourcesError],
  );
  const forecast = useMemo(
    () => (sessions ? forecastUsage(sessions, now, agents) : undefined),
    [sessions, now, agents],
  );
  const performance = useMemo(
    () =>
      sessions && summary
        ? summarizePerformance(sessions, period, now, agents, summary.byAgent)
        : [],
    [sessions, period, now, agents, summary],
  );
  const agentHref: RowHref = (id) =>
    agents.some((agent) => agent.id === id) ? agentPath(id) : undefined;
  const projectHref: RowHref = (id) =>
    projects.some((project) => project.id === id) ? projectPath(id) : undefined;
  return (
    <div className="screen-page usage-workspace">
      <ScreenHeading
        icon={ChartColumn}
        title={text.title}
        description={text.hint}
        actions={
          <div role="group" aria-label={text.period} className="button-row">
            {periods.map((value) => (
              <Button
                key={value}
                size="sm"
                variant={period === value ? "default" : "outline"}
                aria-pressed={period === value}
                onClick={() => {
                  setPeriod(value);
                  setNow(Date.now());
                }}
              >
                {text.periods[value]}
              </Button>
            ))}
          </div>
        }
      />
      <div className="usage-notes">
        <Hint>{text.estimateNote}</Hint>
        <Hint>{text.periodNote}</Hint>
      </div>
      {initialLoading && (
        <div role="status">
          <Hint>{text.loading}</Hint>
        </div>
      )}
      {(loadError || resourcesError) && (
        <RetryHint
          disabled={pending || loadingResources}
          onRetry={() => {
            setRetry((value) => value + 1);
            onRetryResources();
          }}
        >
          {text.loadError}
        </RetryHint>
      )}
      {summary && (
        <>
          <dl className="usage-metrics">
            {[
              [text.estimatedCost, formatCost(summary.totals.estimatedCost)],
              [text.tokensIn, countFormat.format(summary.totals.tokensIn)],
              [text.tokensOut, countFormat.format(summary.totals.tokensOut)],
              [text.sessions, countFormat.format(summary.totals.sessions)],
            ].map(([label, value]) => (
              <Card key={label} className="gap-2 p-5">
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
              </Card>
            ))}
          </dl>
          {summary.totals.sessions === 0 ? (
            <EmptyState>
              <p>{text.empty}</p>
            </EmptyState>
          ) : (
            <>
              <UsageTable title={text.byAgent} rows={summary.byAgent} href={agentHref} />
              <UsageTable title={text.byProject} rows={summary.byProject} href={projectHref} />
              {summary.missingUsage > 0 && <Hint>{text.missingUsage(summary.missingUsage)}</Hint>}
              {summary.missingPrice > 0 && <Hint>{text.missingPrice(summary.missingPrice)}</Hint>}
            </>
          )}
          <UsageForecastCard forecast={forecast} />
          <UsagePerformanceTable rows={performance} href={agentHref} />
        </>
      )}
    </div>
  );
}
