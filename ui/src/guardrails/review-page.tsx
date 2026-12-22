import { useState } from "react";
import { S, scheduleDateTime } from "../../../src/strings";
import type { HeldItem } from "../../../src/guardrails/held-store";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Hint } from "../shared";
import { ConfirmDialog } from "../delete-confirmation";
import { request } from "../lib/bridge-request";

const t = S.guardrails;
export function ReviewPage({ items, loading, error, reload }: { items: HeldItem[]; loading: boolean; error: boolean; reload: () => void }) {
  const [discard, setDiscard] = useState<HeldItem>();
  const [busy, setBusy] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  async function act(item: HeldItem, remove: boolean) {
    if (busy) return;
    setBusy(item.id); setErrors((current) => ({ ...current, [item.id]: "" }));
    try {
      if (remove) { await request(() => window.loom.guardrails.discard(item.id)); setDiscard(undefined); }
      else { const result = await request(() => window.loom.guardrails.approve(item.id)); if (!result.ok) { setErrors((current) => ({ ...current, [item.id]: result.error })); return; } }
      reload();
    } catch { setErrors((current) => ({ ...current, [item.id]: t.reviewError })); setDiscard(undefined); }
    finally { setBusy(undefined); }
  }
  return <div className="form"><h1>{t.reviewTitle}</h1>
    {loading && !items.length && <Hint>{t.loading}</Hint>}
    {error && <Hint error>{t.loadError}</Hint>}
    {!loading && !error && !items.length && <Card className="p-5"><Hint>{t.empty}</Hint></Card>}
    {items.map((item) => <Card key={item.id} className="form p-5">
      <div><h2>{item.agentName}</h2><p className="text-muted-foreground">{item.source} · <time dateTime={item.createdAt}>{scheduleDateTime(item.createdAt)}</time></p></div>
      <p className="font-medium">{t.hits(item.rules.join(", "))}</p>
      {!item.schedule && <Hint>{t.workflowNote}</Hint>}
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted p-4 font-mono text-sm">{item.response}</pre>
      {errors[item.id] && <Hint error>{errors[item.id]}</Hint>}
      <div className="button-row"><Button disabled={!!busy} onClick={() => void act(item, false)}>{t.approve}</Button>
        <Button disabled={!!busy} variant="outline" onClick={() => setDiscard(item)}>{t.discard}</Button></div>
    </Card>)}
    <ConfirmDialog open={!!discard} title={t.discardTitle} description={t.discardDescription} confirmLabel={t.discard} cancelLabel={S.builder.cancel}
      busy={!!busy} onClose={() => setDiscard(undefined)} onConfirm={() => { if (discard) void act(discard, true); }} />
  </div>;
}
