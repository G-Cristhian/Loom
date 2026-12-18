import { useEffect, useMemo, useState } from "react";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { EmptyState, Hint } from "../shared";
import { listAgents } from "../lib/agent-store";
import { listProjects } from "../lib/project-store";
import { listSessions } from "../lib/session-store";
import { summarizeUsage, type UsagePeriod, type UsageRow } from "./usage-summary";

const text = S.usage;
const periods = Object.keys(text.periods) as UsagePeriod[];
const countFormat = new Intl.NumberFormat("en-US");
const costFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatCost = (cost: number | undefined) => cost === undefined ? text.noEstimate
  : cost > 0 && cost < 0.01 ? text.smallEstimate : costFormat.format(cost);

function UsageTable({ title, rows }: { title: string; rows: UsageRow[] }) {
  return <section aria-label={title}>
    <Card className="panel">
      <h2>{title}</h2>
      <div className="overflow-x-auto">
        <table className="profile-table tabular-nums" aria-label={title}>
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

type UsageData = {
  sessions: Awaited<ReturnType<typeof listSessions>>;
  agents: Awaited<ReturnType<typeof listAgents>>;
  projects: Awaited<ReturnType<typeof listProjects>>;
  now: number;
};

export function UsageScreen() {
  const [period, setPeriod] = useState<UsagePeriod>("month");
  const [data, setData] = useState<UsageData>();
  const [initialLoading, setInitialLoading] = useState(true);
  const [pending, setPending] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setPending(true);
    void Promise.all([listSessions(), listAgents(), listProjects()]).then(([sessions, agents, projects]) => {
      if (!cancelled) { setData({ sessions, agents, projects, now: Date.now() }); setLoadError(false); }
    }).catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) { setInitialLoading(false); setPending(false); } });
    return () => { cancelled = true; };
  }, [retry]);
  const summary = useMemo(() => data && summarizeUsage(data.sessions, period, data.now, data.agents, data.projects), [data, period]);
  return <>
    <header className="page-head">
      <div><h1>{text.title}</h1><Hint>{text.hint}</Hint></div>
      <div role="group" aria-label={text.period} className="button-row">
        {periods.map((value) => <Button key={value} size="sm" variant={period === value ? "default" : "outline"}
          aria-pressed={period === value} onClick={() => setPeriod(value)}>{text.periods[value]}</Button>)}
      </div>
    </header>
    <Hint>{text.estimateNote}</Hint>
    <Hint>{text.periodNote}</Hint>
    {initialLoading && <div role="status"><Hint>{text.loading}</Hint></div>}
    {loadError && <div><Hint error>{text.loadError}</Hint>
      <Button variant="outline" disabled={pending} onClick={() => setRetry((value) => value + 1)}>{S.common.retry}</Button></div>}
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
