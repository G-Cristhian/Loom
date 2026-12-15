import type { ReactNode } from "react";
import { Button } from "../components/ui/button";
import { Hint } from "../shared";

interface ConnectionText {
  connection: string;
  checking: string;
  signingIn: string;
  cancel: string;
  recheck: string;
}

export function CliConnectionPanel({ text, busy, status, error, cancelled, onCancel, onRecheck, actions, children }: {
  text: ConnectionText;
  busy: string | null;
  status: string | null;
  error: string | null;
  cancelled: boolean;
  onCancel: () => void;
  onRecheck: () => void;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return <section className="form" aria-label={text.connection}>
    <h3>{text.connection}</h3>
    <p role="status">{busy === "checking" ? text.checking : busy === "login" ? text.signingIn : status}</p>
    {error && <Hint error>{error}</Hint>}
    <div className="flex flex-wrap gap-2">
      {actions}
      {busy === "login" && <Button type="button" variant="outline" disabled={cancelled} onClick={onCancel}>{text.cancel}</Button>}
      <Button type="button" variant="outline" disabled={busy !== null} onClick={onRecheck}>{text.recheck}</Button>
    </div>
    {children}
  </section>;
}
