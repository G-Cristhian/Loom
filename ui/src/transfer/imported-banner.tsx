import { S } from "../../../src/strings";

export function ImportedBanner({ imported }: { imported?: true }) {
  return imported ? <div role="note" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
    <p className="font-medium">{S.transfer.review}</p><p className="hint">{S.transfer.reviewHint}</p>
  </div> : null;
}
