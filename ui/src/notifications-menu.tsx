import { DropdownMenu } from "radix-ui";
import { Bell, ShieldCheck } from "lucide-react";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { useProblems } from "./home-screen";
import type { SessionTurn } from "./sessions/use-session-events";

const text = S.notifications;

function NotificationItems({
  held,
  heldError,
  turns,
}: {
  held: number;
  heldError: boolean;
  turns: Record<string, SessionTurn>;
}) {
  const { problems, loading, loadError } = useProblems(turns);
  const failed = loadError || heldError;
  return (
    <>
      {held > 0 && (
        <DropdownMenu.Item asChild>
          <a href="#/review">
            <ShieldCheck aria-hidden="true" />
            <span>
              <strong>{S.guardrails.reviewTitle}</strong>
              <small>{text.held(held)}</small>
            </span>
          </a>
        </DropdownMenu.Item>
      )}
      {problems.map(({ id, href, icon: Icon, name, label }) => (
        <DropdownMenu.Item key={id} asChild>
          <a href={href}>
            <Icon aria-hidden="true" />
            <span>
              <strong>{name}</strong>
              <small>{label}</small>
            </span>
          </a>
        </DropdownMenu.Item>
      ))}
      {failed ? (
        <p role="alert">{text.loadError}</p>
      ) : loading ? (
        <p role="status">{text.loading}</p>
      ) : (
        !held && !problems.length && <p role="status">{text.empty}</p>
      )}
    </>
  );
}

export function NotificationsMenu({
  held,
  heldError,
  turns,
}: {
  held: number;
  heldError: boolean;
  turns: Record<string, SessionTurn>;
}) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={text.title}
          aria-label={held ? text.waiting(held) : text.title}
        >
          <span className="rail-icon">
            <Bell aria-hidden="true" />
            {held > 0 && <span className="rail-count">{held}</span>}
          </span>
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="create-menu notifications-menu" align="end" sideOffset={6}>
          <DropdownMenu.Label className="workspace-group">{text.title}</DropdownMenu.Label>
          <NotificationItems held={held} heldError={heldError} turns={turns} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
