import { sessionErrors } from "../agents/import-review.js";
import { StorageError } from "../storage-result.js";
import type { TraceStep } from "../sessions/session-trace.js";
import { randomUUID } from "node:crypto";
import type { AgentFileStore } from "../agent-files.js";
import type { SessionFileStore } from "../session-files.js";
import type { createSessionRunner } from "../session-runner.js";
import { traceText } from "../sessions/session-trace.js";
import type { SessionEvent, SessionMessage } from "../sessions/session.js";
import { S } from "../strings.js";
import {
  evaluateCheck,
  parseJudgeReply,
  type AgentTestCase,
  type CaseResult,
  type TestRun,
} from "./agent-tests.js";

export function createAgentTestRunner(options: {
  agents: Pick<AgentFileStore, "readTests" | "saveTestRun">;
  sessions: Pick<SessionFileStore, "get" | "trace" | "writeTrace" | "deleteHidden">;
  runner: Pick<ReturnType<typeof createSessionRunner>, "send">;
  onProgress?: (agentId: string, run: TestRun, running: boolean, total: number) => void;
}) {
  const active = new Map<string, { controller: AbortController; run?: TestRun; total: number }>();
  function publish(id: string, run: TestRun, running: boolean) {
    const state = active.get(id);
    if (state) state.run = structuredClone(run);
    try {
      options.onProgress?.(id, structuredClone(run), running, state?.total ?? run.results.length);
    } catch {}
  }
  async function call(
    agentId: string,
    text: string,
    signal: AbortSignal,
    grading = false,
  ): Promise<{ id?: string; message?: SessionMessage; error?: string }> {
    if (signal.aborted) return { error: S.agentTests.cancelled };
    let settle!: (event: SessionEvent) => void;
    const complete = new Promise<SessionEvent>((resolve) => {
      settle = resolve;
    });
    try {
      const sent = await options.runner.send(
        null,
        { agentId, text },
        (event) => {
          if (event.type === "done" || event.type === "error") settle(event);
        },
        { signal, hidden: true, tools: !grading, grading },
      );
      if ("error" in sent) return { error: sessionErrors[sent.error] };
      const event = await complete;
      if (signal.aborted) return { id: sent.sessionId, error: S.agentTests.cancelled };
      return event.type === "done"
        ? { id: sent.sessionId, message: event.message }
        : {
            id: sent.sessionId,
            error: event.type === "error" ? sessionErrors[event.code] : S.common.error,
          };
    } catch {
      return { error: signal.aborted ? S.agentTests.cancelled : S.common.error };
    }
  }
  async function start(agentId: string, caseIds?: unknown): Promise<TestRun> {
    if (
      caseIds !== undefined &&
      (!Array.isArray(caseIds) || !caseIds.every((id) => typeof id === "string"))
    )
      throw new StorageError("invalid");
    if (active.has(agentId)) throw new Error(S.agentTests.busy);
    const controller = new AbortController();
    active.set(agentId, { controller, total: 0 });
    try {
      const all = await options.agents.readTests(agentId);
      const cases = caseIds === undefined ? all : all.filter((item) => caseIds.includes(item.id));
      if (
        !cases.length ||
        (caseIds && (new Set(caseIds).size !== caseIds.length || cases.length !== caseIds.length))
      )
        throw new Error(S.agentTests.noCases);
      active.get(agentId)!.total = cases.length;
      const run: TestRun = { id: randomUUID(), startedAt: new Date().toISOString(), results: [] };
      publish(agentId, run, true);
      for (const test of cases) {
        if (controller.signal.aborted) {
          run.results.push({
            caseId: test.id,
            name: test.name,
            status: "skipped",
            checks: [],
            answer: "",
            durationMs: 0,
          });
          continue;
        }
        const result = await runCase(agentId, test, controller.signal);
        run.results.push(result);
        publish(agentId, run, true);
      }
      const evicted = await options.agents.saveTestRun(agentId, run);
      for (const old of evicted)
        for (const result of old.results)
          if (result.sessionId)
            await options.sessions.deleteHidden(result.sessionId).catch(() => {});
      publish(agentId, run, false);
      return run;
    } finally {
      active.delete(agentId);
    }
  }
  async function runCase(
    agentId: string,
    test: AgentTestCase,
    signal: AbortSignal,
  ): Promise<CaseResult> {
    const started = Date.now();
    const response = await call(agentId, test.prompt, signal);
    const answer = response.message?.role === "agent" ? response.message.text : "";
    const result: CaseResult = {
      caseId: test.id,
      name: test.name,
      status: "failed",
      checks: [],
      answer: traceText(answer),
      durationMs: 0,
      ...(response.id ? { sessionId: response.id } : {}),
      ...(response.error ? { error: response.error } : {}),
    };
    async function addUsage(id?: string) {
      if (!id) return;
      const usage = (await options.sessions.get(id)).usage;
      if (usage) {
        result.tokensIn = (result.tokensIn ?? 0) + usage.tokensIn;
        result.tokensOut = (result.tokensOut ?? 0) + usage.tokensOut;
      }
      return usage;
    }
    await addUsage(response.id);
    if (response.message?.role === "agent" && response.message.guardrail) {
      const guardrail = response.message.guardrail;
      result.status = !guardrail.held && guardrail.rules.length ? "flagged" : "failed";
      if (guardrail.held) result.held = true;
      result.error = guardrail.held
        ? S.guardrails.held(guardrail.rules.join(", "))
        : guardrail.rules.length
          ? S.guardrails.flagged(guardrail.rules.join(", "))
          : S.guardrails.blocked(guardrail.blocked!.join(", "));
    }
    if (!response.error && response.message?.role !== "agent") result.error = S.agentTests.noAnswer;
    if (response.message?.failed && !result.error) result.error = S.common.error;
    if (
      !response.error &&
      response.message?.role === "agent" &&
      !response.message.failed &&
      !response.message.guardrail?.held
    ) {
      const judgeSteps: TraceStep[] = [];
      const judgeIds: string[] = [];
      for (const check of test.checks) {
        if (signal.aborted) {
          result.error = S.agentTests.cancelled;
          break;
        }
        if (check.kind !== "judge") {
          result.checks.push(evaluateCheck(check, answer));
          continue;
        }
        const judgeStart = new Date().toISOString();
        const judged = await call(
          agentId,
          S.agentTests.judgePrompt(check.value, answer.slice(0, 12000)),
          signal,
          true,
        );
        const usage = await addUsage(judged.id);
        const verdict =
          judged.error || judged.message?.role !== "agent" || judged.message.guardrail
            ? {
                passed: false,
                reason:
                  judged.error ??
                  (judged.message?.role === "agent"
                    ? S.agentTests.judgeGuardrail
                    : S.agentTests.invalidJudge),
              }
            : parseJudgeReply(judged.message.text);
        result.checks.push({ check, ...verdict });
        judgeSteps.push({
          kind: "judge",
          startedAt: judgeStart,
          endedAt: new Date().toISOString(),
          durationMs: Math.max(0, Date.now() - Date.parse(judgeStart)),
          passed: verdict.passed,
          reason: traceText(verdict.reason),
          ...(usage ? { tokensIn: usage.tokensIn, tokensOut: usage.tokensOut } : {}),
        });
        if (judged.id) judgeIds.push(judged.id);
      }
      if (response.id && judgeSteps.length) {
        const trace = await options.sessions.trace(response.id);
        if (trace) {
          trace.steps.push(...judgeSteps.slice(0, Math.max(0, 10000 - trace.steps.length)));
          await options.sessions.writeTrace(response.id, trace);
        }
      }
      for (const id of judgeIds) await options.sessions.deleteHidden(id).catch(() => {});
      if (
        result.checks.length === test.checks.length &&
        result.checks.every((check) => check.passed) &&
        !signal.aborted
      )
        result.status = response.message.guardrail?.rules.length ? "flagged" : "passed";
      else result.status = "failed";
    }
    result.durationMs = Date.now() - started;
    return result;
  }
  return {
    start,
    cancel(id: string) {
      active.get(id)?.controller.abort();
    },
    busy(id: string) {
      return active.has(id);
    },
    status(id: string) {
      const state = active.get(id);
      return state?.run ? { run: structuredClone(state.run), total: state.total } : null;
    },
  };
}
