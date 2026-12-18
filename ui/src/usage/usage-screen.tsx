import { useEffect, useId, useMemo, useState } from "react";
import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { EmptyState, Hint, RetryHint } from "../shared";
import { listSessions } from "../lib/session-store";
import { summarizeUsage, type UsagePeriod, type UsageRow } from "./usage-summary";

const text = S.usage;
const periods = Object.keys(text.periods) as UsagePeriod[];
const countFormat = new Intl.NumberFormat("en-US");
const costFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatCost = (cost: number | undefined) => cost === undefined ? text.noEstimate
  : cost > 0 && cost < 0.01 ? text.smallEstimate : costFormat.format(cost);

function UsageTable({ title, rows }: { title: string; rows: UsageRow[] }) {
  const titleId = useId();
  return <section>
    <Card className="panel">
      <h2 id={titleId}>{title}</h2>
      <div className="overflow-x-auto">
        <table className="profile-table tabular-nums" aria-labelledby={titleId}>
          <thead><tr>
            {[text.name, text.sessions, text.tokensIn, text.tokensOut, text.estimatedCost].map((label) =>
              <th key={label} scope="col" className="whitespace-nowrap">{label}</th>)}
          </tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}>
            <th scope="row" className="break-words">{row.name}</th>
            <td>{countFormat.format(row.sessions)}</td><td>{countFormat.format(row.tokensIn)}</td>
            <td>{countFormat.format(row.tokensOut)}</td><td className="whitespace-nowrap">{formatCost(row.estimatedCost)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </Card>
  </section>;
}

export function UsageScreen({ agents, projects, loadingResources, resourcesError, onRetryResources }: {
  agents: SavedAgent[]; projects: SavedProject[]; loadingResources: boolean; resourcesError: boolean; onRetryResources: () => void;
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
    void listSessions().then((saved) => {
      if (!cancelled) { setSessions(saved); setNow(Date.now()); setLoadError(false); }
    }).catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) setPending(false); });
    return () => { cancelled = true; };
  }, [retry]);
  useEffect(() => {
    if (!pending && !loadingResources) setInitialLoading(false);
  }, [pending, loadingResources]);
  const summary = useMemo(() => sessions && !loadingResources && !resourcesError
    ? summarizeUsage(sessions, period, now, agents, projects) : undefined,
  [sessions, period, now, agents, projects, loadingResources, resourcesError]);
  return <>
    <header className="page-head">
      <div><h1>{text.title}</h1><Hint>{text.hint}</Hint></div>
      <div role="group" aria-label={text.period} className="button-row">
        {periods.map((value) => <Button key={value} size="sm" variant={period === value ? "default" : "outline"}
          aria-pressed={period === value} onClick={() => { setPeriod(value); setNow(Date.now()); }}>{text.periods[value]}</Button>)}
      </div>
    </header>
    <Hint>{text.estimateNote}</Hint>
    <Hint>{text.periodNote}</Hint>
    {initialLoading && <div role="status"><Hint>{text.loading}</Hint></div>}
    {(loadError || resourcesError) && <RetryHint disabled={pending || loadingResources} onRetry={() => {
      setRetry((value) => value + 1); onRetryResources();
    }}>{text.loadError}</RetryHint>}
    {summary && <>
      <dl className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {[
          [text.estimatedCost, formatCost(summary.totals.estimatedCost)],
          [text.tokensIn, countFormat.format(summary.totals.tokensIn)],
          [text.tokensOut, countFormat.format(summary.totals.tokensOut)],
          [text.sessions, countFormat.format(summary.totals.sessions)],
        ].map(([label, value]) => <Card key={label} className="gap-2 p-5">
          <dt className="text-sm text-muted-foreground">{label}</dt><dd className="text-2xl font-semibold tabular-nums">{value}</dd>
        </Card>)}
      </dl>
      {summary.totals.sessions === 0 ? <EmptyState><p>{text.empty}</p></EmptyState> : <>
        <UsageTable title={text.byAgent} rows={summary.byAgent} />
        <UsageTable title={text.byProject} rows={summary.byProject} />
        {summary.missingUsage > 0 && <Hint>{text.missingUsage(summary.missingUsage)}</Hint>}
        {summary.missingPrice > 0 && <Hint>{text.missingPrice(summary.missingPrice)}</Hint>}
      </>}
    </>}
  </>;
}
