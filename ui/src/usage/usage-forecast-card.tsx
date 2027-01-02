import { useId } from "react";
import { S } from "../../../src/strings";
import { Card } from "../components/ui/card";
import { EmptyState, Hint } from "../shared";
import type { UsageForecast } from "./usage-forecast";
import { formatCost } from "./usage-format";

const text = S.usage;

export function UsageForecastCard({ forecast }: { forecast: UsageForecast | undefined }) {
  const titleId = useId();
  return (
    <section>
      <Card className="panel">
        <h2 id={titleId}>{text.forecast}</h2>
        <Hint>{text.forecastNote}</Hint>
        {!forecast ? (
          <EmptyState>
            <p>{text.forecastEmpty}</p>
          </EmptyState>
        ) : (
          <>
            <Hint>{text.forecastWindow(Math.max(7, Math.floor(forecast.windowDays)))}</Hint>
            {forecast.byAgent.length === 0 ? (
              <EmptyState>
                <p>{text.forecastNoCost}</p>
              </EmptyState>
            ) : (
              <div className="overflow-x-auto">
                <table className="profile-table tabular-nums" aria-labelledby={titleId}>
                  <thead>
                    <tr>
                      <th scope="col">{text.agent}</th>
                      <th scope="col">{text.forecastEstimate}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {forecast.byAgent.map((row) => (
                      <tr key={row.id}>
                        <th scope="row" className="break-words">
                          {row.name}
                        </th>
                        <td className="whitespace-nowrap">{formatCost(row.estimatedCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">{text.total}</th>
                      <td className="whitespace-nowrap font-semibold">
                        {formatCost(forecast.total)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {forecast.missingUsage > 0 && <Hint>{text.missingUsage(forecast.missingUsage)}</Hint>}
            {forecast.missingPrice > 0 && <Hint>{text.missingPrice(forecast.missingPrice)}</Hint>}
          </>
        )}
      </Card>
    </section>
  );
}
