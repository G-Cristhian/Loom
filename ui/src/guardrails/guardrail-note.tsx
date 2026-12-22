import type { GuardrailSummary } from "../../../src/guardrails/guardrails";
import { S } from "../../../src/strings";

export function GuardrailNote({ guardrail }: { guardrail: GuardrailSummary }) {
  return <p>{S.guardrails.hits(guardrail.rules.join(", "))} {guardrail.held && <a href="#/review">{S.guardrails.openReview}</a>}</p>;
}
