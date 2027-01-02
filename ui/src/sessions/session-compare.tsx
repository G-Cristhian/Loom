import { useEffect, useId, useRef, useState } from "react";
import type { Session } from "../../../src/sessions/session";
import type { SavedProject } from "../../../src/projects/project";
import type { TurnPair } from "../../../src/sessions/compare-sessions";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { EmptyState, Hint, formatMediumDate } from "../shared";
import { sessionComparePath, sessionPath } from "../lib/hash-router";
import { getSession } from "../lib/session-store";

const text = S.sessions.compare;
type Side = "left" | "right";

function SessionHeader({
  session,
  project,
  side,
}: {
  session: Session;
  project?: SavedProject;
  side: Side;
}) {
  return (
    <header className="session-compare-header" aria-label={text.side[side]}>
      <h2>{session.agentName}</h2>
      <p>{S.backend.names[session.agentBackend]}</p>
      {project && <p>{project.name}</p>}
      <Hint>
        {text.created}{" "}
        <time dateTime={session.createdAt}>{formatMediumDate(session.createdAt)}</time>
      </Hint>
    </header>
  );
}

function ComparedTurns({ pair, number }: { pair: TurnPair; number: number }) {
  const titleId = useId();
  const rows = Array.isArray(pair.diff) ? pair.diff : undefined;
  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} className="session-compare-turn-title">
        {text.turn(number)}
      </h2>
      {!rows && <Hint>{text.tooLarge}</Hint>}
      <div className="session-compare-columns session-compare-turn">
        {(["left", "right"] as const).map((side) => {
          const turn = pair[side];
          return (
            <article
              key={side}
              aria-label={text.side[side]}
              className="session-compare-side"
              style={{ gridRow: `span ${2 + (rows?.length ?? 1)}` }}
            >
              <div className="session-compare-prompt">
                <h3>{text.prompt}</h3>
                {turn ? <p>{turn.prompt}</p> : <Hint>{text.noMatch}</Hint>}
              </div>
              <div className="session-compare-response-title">
                <h3>{text.response}</h3>
                {turn?.failed && <Hint error>{text.failed}</Hint>}
              </div>
              {rows ? (
                rows.map((row, index) => {
                  const line = row[side];
                  const marked =
                    line !== undefined &&
                    (row.kind === "changed" ||
                      row.kind === (side === "left" ? "removed" : "added"));
                  return (
                    <div
                      key={index}
                      aria-hidden={line === undefined ? true : undefined}
                      className={`session-compare-line${marked ? (side === "left" ? " session-compare-removed" : " session-compare-added") : ""}`}
                    >
                      {marked && (
                        <span className="sr-only">
                          {side === "left" ? text.removed : text.added}{" "}
                        </span>
                      )}
                      {line}
                    </div>
                  );
                })
              ) : (
                <pre className="session-compare-plain">{turn?.response}</pre>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

function summary(pairs: TurnPair[]): string {
  const incomplete = pairs.some((pair) => !Array.isArray(pair.diff));
  const count = pairs.reduce(
    (total, pair) =>
      total +
      (Array.isArray(pair.diff) ? pair.diff.filter((row) => row.kind !== "same").length : 0),
    0,
  );
  return incomplete ? text.incompleteCount : count ? text.differences(count) : text.identical;
}

function Comparison({
  left,
  right,
  pairs,
  projects,
}: {
  left: Session;
  right: Session;
  pairs: TurnPair[];
  projects: SavedProject[];
}) {
  return (
    <>
      <div className="session-compare-columns">
        <SessionHeader
          session={left}
          side="left"
          project={projects.find((project) => project.id === left.projectId)}
        />
        <SessionHeader
          session={right}
          side="right"
          project={projects.find((project) => project.id === right.projectId)}
        />
      </div>
      {pairs.map((pair, index) => (
        <ComparedTurns key={index} pair={pair} number={index + 1} />
      ))}
    </>
  );
}

export function SessionCompare({
  leftId,
  rightId,
  projects,
  navigate,
}: {
  leftId: string;
  rightId: string;
  projects: SavedProject[];
  navigate: (path: string) => void;
}) {
  const [result, setResult] = useState<{
    leftId: string;
    rightId: string;
    comparison?: { sessions: [Session, Session]; pairs: TurnPair[] };
    error?: "load" | "comparison";
  }>();
  const [retry, setRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    let cancelled = false;
    let loaded = false;
    let worker: Worker | undefined;
    function fail() {
      worker?.terminate();
      if (!cancelled) setResult({ leftId, rightId, error: loaded ? "comparison" : "load" });
    }
    setResult(undefined);
    void Promise.all([getSession(leftId), getSession(rightId)])
      .then((sessions) => {
        if (cancelled) return;
        loaded = true;
        worker = new Worker(new URL("./session-compare.worker.ts", import.meta.url), {
          type: "module",
        });
        worker.onmessage = (event: MessageEvent<TurnPair[]>) => {
          worker?.terminate();
          if (!cancelled)
            setResult({ leftId, rightId, comparison: { sessions, pairs: event.data } });
        };
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.postMessage(sessions);
      })
      .catch(fail);
    return () => {
      cancelled = true;
      worker?.terminate();
    };
  }, [leftId, rightId, retry]);
  const current = result?.leftId === leftId && result.rightId === rightId ? result : undefined;
  return (
    <div className="session-compare-page">
      <header className="page-head">
        <h1 ref={heading} tabIndex={-1}>
          {text.title}
        </h1>
        <div className="button-row">
          <Button variant="outline" onClick={() => navigate(sessionComparePath(rightId, leftId))}>
            {text.swap}
          </Button>
          <Button asChild variant="ghost">
            <a href={sessionPath(leftId)}>{text.back}</a>
          </Button>
        </div>
      </header>
      <div className={!current ? "empty-state" : undefined}>
        <p role="status" className={!current ? "hint" : undefined}>
          {current?.comparison
            ? summary(current.comparison.pairs)
            : current?.error
              ? ""
              : text.loading}
        </p>
      </div>
      {current?.error ? (
        <EmptyState>
          <Hint error>
            {current.error === "comparison" ? text.comparisonError : text.loadError}
          </Hint>
          <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>
            {text.retry}
          </Button>
        </EmptyState>
      ) : current?.comparison ? (
        <Comparison
          left={current.comparison.sessions[0]}
          right={current.comparison.sessions[1]}
          pairs={current.comparison.pairs}
          projects={projects}
        />
      ) : null}
    </div>
  );
}
