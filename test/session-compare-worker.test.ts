import { afterEach, expect, it, vi } from "vitest";
import type { Session } from "../src/sessions/session.js";

afterEach(() => vi.unstubAllGlobals());

it("loads the real worker module and posts the comparison of the supplied sessions", async () => {
  const worker = {
    postMessage: vi.fn(),
    onmessage: null as ((event: MessageEvent<[Session, Session]>) => void) | null,
  };
  vi.stubGlobal("self", worker);
  await import("../ui/src/sessions/session-compare.worker");
  const createdAt = "2026-01-01T12:00:00.000Z";
  const session = (id: string, response: string): Session => ({
    id,
    title: id,
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    createdAt,
    updatedAt: createdAt,
    messages: [
      { id: `${id}-prompt`, role: "user", text: id, createdAt },
      { id: `${id}-reply`, role: "agent", text: response, createdAt },
    ],
  });
  expect(worker.onmessage).toBeTypeOf("function");
  worker.onmessage!({
    data: [session("left", "same\nold"), session("right", "same\nnew")],
  } as MessageEvent<[Session, Session]>);
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith([
    {
      left: { prompt: "left", response: "same\nold", failed: false },
      right: { prompt: "right", response: "same\nnew", failed: false },
      diff: [
        { kind: "same", left: "same", right: "same" },
        { kind: "changed", left: "old", right: "new" },
      ],
    },
  ]);
});
