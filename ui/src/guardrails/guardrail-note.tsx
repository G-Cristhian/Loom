import type { GuardrailSummary } from "../../../src/guardrails/guardrails";
import { S } from "../../../src/strings";

export function GuardrailNote({ guardrail }: { guardrail: GuardrailSummary }) {
  return (
    <p>
      {!!guardrail.rules.length && S.guardrails.hits(guardrail.rules.join(", "))}{" "}
      {guardrail.blocked?.length ? S.guardrails.blocked(guardrail.blocked.join(", ")) : null}{" "}
      {guardrail.held && <a href="#/review">{S.guardrails.openReview}</a>}
    </p>
  );
}
