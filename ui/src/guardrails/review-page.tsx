import { ShieldCheck } from "lucide-react";
import { ScreenHeading, ScreenMetrics } from "../screen-layout";
import { screenCopy } from "../screen-copy";
import { useState } from "react";
import { S, scheduleDateTime } from "../../../src/strings";
import type { HeldItem } from "../../../src/guardrails/held-store";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Hint } from "../shared";
import { ConfirmDialog } from "../delete-confirmation";
import { request } from "../lib/bridge-request";

const t = S.guardrails;
export function ReviewPage({
  items,
  loading,
  error,
  reload,
}: {
  items: HeldItem[];
  loading: boolean;
  error: boolean;
  reload: () => void;
}) {
  const [discard, setDiscard] = useState<HeldItem>();
  const [busy, setBusy] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  async function act(item: HeldItem, remove: boolean) {
    if (busy) return;
    setBusy(item.id);
    setErrors((current) => ({ ...current, [item.id]: "" }));
    try {
      if (remove) {
        await request(() => window.loom.guardrails.discard(item.id));
        setDiscard(undefined);
      } else {
        const result = await request(() => window.loom.guardrails.approve(item.id));
        if (!result.ok) {
          setErrors((current) => ({ ...current, [item.id]: result.error }));
          return;
        }
      }
      reload();
    } catch {
      setErrors((current) => ({ ...current, [item.id]: t.reviewError }));
      setDiscard(undefined);
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <div className="screen-page review-workspace">
      <ScreenHeading
        icon={ShieldCheck}
        title={t.reviewTitle}
        description={screenCopy.review}
        actions={
          <Button variant="outline" disabled={loading || !!busy} onClick={reload}>
            {screenCopy.refresh}
          </Button>
        }
      />
      {!loading && !error && (
        <ScreenMetrics
          items={[
            { label: screenCopy.waiting, value: items.length },
            { label: screenCopy.agents, value: new Set(items.map((item) => item.agentId)).size },
            { label: screenCopy.rules, value: new Set(items.flatMap((item) => item.rules)).size },
          ]}
        />
      )}
      {loading && !items.length && <Hint>{t.loading}</Hint>}
      {error && <Hint error>{t.loadError}</Hint>}
      {!loading && !error && !items.length && (
        <Card className="review-empty">
          <ShieldCheck aria-hidden="true" />
          <h2>{t.empty}</h2>
        </Card>
      )}
      {items.map((item) => (
        <Card key={item.id} className="form review-card">
          <div>
            <h2>{item.agentName}</h2>
            <p className="text-muted-foreground">
              {item.source} ·{" "}
              <time dateTime={item.createdAt}>{scheduleDateTime(item.createdAt)}</time>
            </p>
          </div>
          <p className="review-rule-hits">{t.hits(item.rules.join(", "))}</p>
          {!item.schedule && <Hint>{t.workflowNote}</Hint>}
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted p-4 font-mono text-sm">
            {item.response}
          </pre>
          {errors[item.id] && <Hint error>{errors[item.id]}</Hint>}
          <div className="button-row">
            <Button disabled={!!busy} onClick={() => void act(item, false)}>
              {t.approve}
            </Button>
            <Button disabled={!!busy} variant="outline" onClick={() => setDiscard(item)}>
              {t.discard}
            </Button>
          </div>
        </Card>
      ))}
      <ConfirmDialog
        open={!!discard}
        title={t.discardTitle}
        description={t.discardDescription}
        confirmLabel={t.discard}
        cancelLabel={S.builder.cancel}
        busy={!!busy}
        onClose={() => setDiscard(undefined)}
        onConfirm={() => {
          if (discard) void act(discard, true);
        }}
      />
    </div>
  );
}
