import type { ReactNode } from "react";
import { S } from "../../../src/strings";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Hint } from "../shared";

export function FormHeader({
  title,
  titleId,
  description,
  saveLabel,
  saving,
  error,
  onCancel,
  onSave,
  showSave = true,
  badge,
  children,
}: {
  title: string;
  description?: string;
  saveLabel: string;
  saving: boolean;
  error: string | null;
  titleId?: string;
  onCancel: () => void;
  onSave?: () => void;
  showSave?: boolean;
  badge?: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        {badge ? (
          <div className="profile-title">
            <h1 id={titleId}>{title}</h1>
            <Badge>{badge}</Badge>
          </div>
        ) : (
          <h1 id={titleId}>{title}</h1>
        )}
        {description && <p className="description">{description}</p>}
      </div>
      <div className="form-actions">
        <div className="button-row">
          {children}
          <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
            {S.builder.cancel}
          </Button>
          {showSave && (
            <Button type={onSave ? "button" : "submit"} disabled={saving} onClick={onSave}>
              {saveLabel}
            </Button>
          )}
        </div>
        {error && <Hint error>{error}</Hint>}
      </div>
    </header>
  );
}
