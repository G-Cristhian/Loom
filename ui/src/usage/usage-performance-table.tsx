import { useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { EmptyState } from "../shared";
import { countFormat, formatDuration, formatFailureRate } from "./usage-format";
import {
  sortPerformance,
  type PerformanceColumn,
  type PerformanceRow,
  type SortDirection,
} from "./usage-performance";
import { UsageRowName, type RowHref } from "./usage-row-name";

const text = S.usage;
const columns: [PerformanceColumn, string][] = [
  ["name", text.agent],
  ["runs", text.runs],
  ["averageDurationMs", text.averageDuration],
  ["failureRate", text.failureRate],
  ["totalTokens", text.totalTokens],
];

export function UsagePerformanceTable({ rows, href }: { rows: PerformanceRow[]; href: RowHref }) {
  const titleId = useId();
  const [sort, setSort] = useState<{ column: PerformanceColumn; direction: SortDirection }>({
    column: "totalTokens",
    direction: "descending",
  });
  const sorted = useMemo(() => sortPerformance(rows, sort.column, sort.direction), [rows, sort]);
  return (
    <section>
      <Card className="panel">
        <h2 id={titleId}>{text.performance}</h2>
        {!rows.some((row) => row.runs > 0) ? (
          <EmptyState>
            <p>{text.performanceEmpty}</p>
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="profile-table tabular-nums" aria-labelledby={titleId}>
              <thead>
                <tr>
                  {columns.map(([column, label]) => {
                    const active = sort.column === column;
                    const Icon = active
                      ? sort.direction === "ascending"
                        ? ArrowUp
                        : ArrowDown
                      : ArrowUpDown;
                    return (
                      <th
                        key={column}
                        scope="col"
                        aria-sort={active ? sort.direction : undefined}
                        className="whitespace-nowrap"
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="-mx-2 h-8 font-semibold"
                          onClick={() =>
                            setSort({
                              column,
                              direction:
                                active && sort.direction === "ascending"
                                  ? "descending"
                                  : "ascending",
                            })
                          }
                        >
                          {label}
                          <Icon aria-hidden="true" />
                        </Button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sorted.map((row) => (
                  <tr key={row.id}>
                    <UsageRowName name={row.name} href={href(row.id)} />
                    <td>{countFormat.format(row.runs)}</td>
                    <td className="whitespace-nowrap">{formatDuration(row.averageDurationMs)}</td>
                    <td>{row.runs ? formatFailureRate(row.failureRate) : text.noData}</td>
                    <td>{countFormat.format(row.totalTokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </section>
  );
}
