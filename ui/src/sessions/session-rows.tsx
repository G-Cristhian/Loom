import { ArrowRight, Clock, Folder, MessageSquare, Play } from "lucide-react";
import { S } from "../../../src/strings";
import type { SessionSummary } from "../../../src/sessions/session";
import { projectPath, sessionContinuePath, sessionPath } from "../lib/hash-router";
import { dateTimeLabel } from "../lib/relative-time";
import { RowMenu, RowMenuItem } from "../row-menu";
import { Hint, RetryHint } from "../shared";

export function SessionRows({
  sessions,
  limit,
  empty,
  projectNames,
  loading,
  loadError,
  onRetry,
}: {
  sessions: SessionSummary[];
  limit: number;
  empty: string;
  projectNames?: ReadonlyMap<string, string>;
  loading: boolean;
  loadError: boolean;
  onRetry: () => void;
}) {
  if (loading) return <Hint>{S.sessions.loading}</Hint>;
  if (loadError) return <RetryHint onRetry={onRetry}>{S.sessions.listError}</RetryHint>;
  if (!sessions.length) return <Hint>{empty}</Hint>;
  return (
    <>
      <ul className="session-rows">
        {sessions.slice(0, limit).map((session) => {
          const project = session.projectId && projectNames?.get(session.projectId);
          return (
            <li key={session.id}>
              <span className="row-icon" aria-hidden="true">
                <Play />
              </span>
              <div className="session-row-text">
                <a href={sessionPath(session.id)}>{session.title}</a>
                {session.preview && session.preview !== session.title && (
                  <Hint>{session.preview}</Hint>
                )}
              </div>
              {project && (
                <span className="session-row-project">
                  <Folder aria-hidden="true" />
                  <span>{project}</span>
                </span>
              )}
              <time dateTime={session.updatedAt}>
                <Clock aria-hidden="true" />
                {dateTimeLabel(session.updatedAt)}
              </time>
              <RowMenu name={session.title}>
                <RowMenuItem href={sessionPath(session.id)}>
                  <MessageSquare aria-hidden="true" />
                  {S.sessions.open}
                </RowMenuItem>
                <RowMenuItem href={sessionContinuePath(session.id)}>
                  <ArrowRight aria-hidden="true" />
                  {S.sessions.continueInNew}
                </RowMenuItem>
                {project && (
                  <RowMenuItem href={projectPath(session.projectId!)}>
                    <Folder aria-hidden="true" />
                    {S.projects.open}
                  </RowMenuItem>
                )}
              </RowMenu>
            </li>
          );
        })}
      </ul>
      {sessions.length > limit && (
        <a href="#/sessions" className="self-start underline">
          {S.sessions.viewAll}
        </a>
      )}
    </>
  );
}
