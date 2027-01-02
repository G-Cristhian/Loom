import type { LucideIcon } from "lucide-react";
import { S } from "../../../src/strings";
import type { SessionSummary } from "../../../src/sessions/session";
import { sessionPath } from "../lib/hash-router";
import { compareSessionSummaries, listSessions } from "../lib/session-store";
import { useSavedList } from "../lib/use-saved-list";
import { formatMediumDate, Hint, ProfileCard, RetryHint } from "../shared";

const RECENT_SESSIONS = 5;

function SessionLinks({
  matches,
  empty,
}: {
  matches: (session: SessionSummary) => boolean;
  empty: string;
}) {
  const { items, loading, loadError, reload } = useSavedList(listSessions, compareSessionSummaries);
  if (loading) return <Hint>{S.sessions.loading}</Hint>;
  if (loadError) return <RetryHint onRetry={reload}>{S.sessions.listError}</RetryHint>;
  const sessions = items.filter(matches);
  if (!sessions.length) return <Hint>{empty}</Hint>;
  return (
    <>
      <ul>
        {sessions.slice(0, RECENT_SESSIONS).map((session) => (
          <li key={session.id} className="tool-row">
            <div className="profile-tool-heading">
              <a href={sessionPath(session.id)} className="profile-text underline">
                {session.title}
              </a>
              <Hint>
                <time dateTime={session.updatedAt}>{formatMediumDate(session.updatedAt)}</time>
              </Hint>
            </div>
          </li>
        ))}
      </ul>
      {sessions.length > RECENT_SESSIONS && (
        <a href="#/sessions" className="self-start underline">
          {S.sessions.viewAll}
        </a>
      )}
    </>
  );
}

export function RecentSessions({
  icon,
  ...props
}: Parameters<typeof SessionLinks>[0] & { icon?: LucideIcon }) {
  return (
    <ProfileCard title={S.nav.sessions} icon={icon}>
      <SessionLinks {...props} />
    </ProfileCard>
  );
}
