import { expect, it } from "vitest";
import { codexFailure, codexSession } from "../src/sessions/codex-session.js";
import { BACKENDS } from "../src/agents/agent-data.js";
import { S } from "../src/strings.js";

it("offers the verified Codex default", () => expect(BACKENDS.codex.models[0].id).toBe("auto"));
it.each([
  { type: "turn.failed", error: { message: "failure reason" } },
  { type: "error", message: "failure reason" },
])("keeps the failure reason from $type", (event) => {
  expect(codexSession({} as never).parse(JSON.stringify(event))).toContainEqual({
    type: "failed",
    reason: "failure reason",
  });
});
it("maps model rejection, sign-in and redacted unknown errors", () => {
  expect(codexFailure("The model is not supported", "gpt-bad")).toBe(
    S.sessions.errors.codexBadModel("gpt-bad"),
  );
  expect(codexFailure("Not logged in", "x")).toBe(S.sessions.errors.codexNotSignedIn);
  expect(codexFailure("Oops token=private-secret", "x")).toBe(
    S.sessions.errors.codexStopped("Oops token=[redacted]"),
  );
});
