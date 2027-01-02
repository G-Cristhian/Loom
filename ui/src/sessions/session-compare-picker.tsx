import { useRef, useState } from "react";
import type { SessionSummary } from "../../../src/sessions/session";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Field, Hint, formatMediumDate } from "../shared";

export function SessionComparePicker({
  currentId,
  sessions,
  loading,
  error,
  onRetry,
  onClose,
  onSelect,
  returnFocus,
}: {
  currentId: string;
  sessions: SessionSummary[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onClose: () => void;
  onSelect: (id: string) => void;
  returnFocus: () => void;
}) {
  const [query, setQuery] = useState("");
  const selected = useRef(false);
  const filter = query.trim().toLocaleLowerCase();
  const items = sessions.filter(
    (session) =>
      session.id !== currentId &&
      (session.agentName.toLocaleLowerCase().includes(filter) ||
        (session.title || session.preview).toLocaleLowerCase().includes(filter)),
  );
  const text = S.sessions.compare;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="confirm-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!selected.current) returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{text.pickerTitle}</DialogTitle>
          <DialogDescription>{text.pickerHint}</DialogDescription>
        </DialogHeader>
        <Field label={text.filter}>
          <Input
            type="search"
            value={query}
            placeholder={text.filterPlaceholder}
            onChange={(event) => setQuery(event.target.value)}
          />
        </Field>
        {loading ? (
          <p className="hint" role="status">
            {text.loading}
          </p>
        ) : error ? (
          <div>
            <Hint error>{text.listError}</Hint>
            <Button variant="outline" onClick={onRetry}>
              {text.retry}
            </Button>
          </div>
        ) : (
          <ul className="session-compare-picker">
            {items.map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  onClick={() => {
                    selected.current = true;
                    onSelect(session.id);
                  }}
                >
                  <strong>{session.agentName}</strong>
                  <span>{session.title || session.preview}</span>
                  <time dateTime={session.updatedAt}>{formatMediumDate(session.updatedAt)}</time>
                </button>
              </li>
            ))}
            {!items.length && (
              <li>
                <p className="hint" role="status">
                  {text.empty}
                </p>
              </li>
            )}
          </ul>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{text.cancel}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
