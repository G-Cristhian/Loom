import type { ReactNode } from "react";
import { S } from "../../../src/strings";
import type { CliAction } from "./use-cli-connection";
import { Button } from "../components/ui/button";
import { Hint } from "../shared";

export function CliConnectionPanel({
  checking,
  busy,
  status,
  error,
  cancelDisabled,
  onCancel,
  onRecheck,
  actions,
  children,
}: {
  checking: string;
  busy: CliAction | null;
  status: string | null;
  error: string | null;
  cancelDisabled: boolean;
  onCancel: () => void;
  onRecheck: () => void;
  actions: ReactNode;
  children?: ReactNode;
}) {
  const text = S.backend.cli;
  return (
    <section className="form" aria-label={text.connection}>
      <h3>{text.connection}</h3>
      <p role="status">
        {busy === "checking" ? checking : busy === "login" ? text.signingIn : status}
      </p>
      {error && <Hint error>{error}</Hint>}
      <div className="flex flex-wrap gap-2">
        {actions}
        {busy === "login" && (
          <Button type="button" variant="outline" disabled={cancelDisabled} onClick={onCancel}>
            {text.cancel}
          </Button>
        )}
        <Button type="button" variant="outline" disabled={busy !== null} onClick={onRecheck}>
          {text.recheck}
        </Button>
      </div>
      {children}
    </section>
  );
}
