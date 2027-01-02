// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Markdown from "react-markdown";
import {
  SessionChat,
  STREAMING_MARKDOWN_INTERVAL_MS,
  STREAMING_MARKDOWN_LIMIT,
} from "../ui/src/sessions/session-chat";
import type { Session } from "../src/sessions/session.js";

vi.mock("react-markdown", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-markdown")>();
  return { ...original, default: vi.fn(original.default) };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function chat() {
  const session: Session = {
    id: "streaming",
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    title: "Conversation",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages: [
      { id: "saved", role: "agent", text: "# Saved reply", createdAt: "2026-01-01T00:00:00.000Z" },
    ],
  };
  const props = {
    session,
    agentsReady: false,
    sending: false,
    onSend: vi.fn(async () => true),
    error: false,
  };
  const view = render(createElement(SessionChat, props));
  await screen.findByRole("heading", { name: "Saved reply" });
  vi.useFakeTimers();
  vi.mocked(Markdown).mockClear();
  return {
    ...view,
    update(text: string, running = true) {
      view.rerender(
        createElement(SessionChat, {
          ...props,
          turn: { running, text },
          session: running
            ? session
            : {
                ...session,
                messages: [
                  ...session.messages,
                  { id: "finished", role: "agent", text, createdAt: session.createdAt },
                ],
              },
        }),
      );
    },
  };
}
const tick = (ms = STREAMING_MARKDOWN_INTERVAL_MS) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

it("throttles many quick chunks to four Markdown updates per second and shows the latest within the interval", async () => {
  const view = await chat();
  view.update("");
  vi.mocked(Markdown).mockClear();
  for (let interval = 0; interval < 4; interval++) {
    for (let chunk = 0; chunk < 25; chunk++) {
      view.update(`**Chunk ${interval * 25 + chunk}**`);
      await tick(STREAMING_MARKDOWN_INTERVAL_MS / 25);
    }
    expect(screen.getByText(`Chunk ${interval * 25 + 24}`).tagName).toBe("STRONG");
    expect(Markdown).toHaveBeenCalledTimes(interval + 1);
  }
  view.update("**Latest trailing text**");
  await tick(STREAMING_MARKDOWN_INTERVAL_MS - 1);
  expect(screen.queryByText("Latest trailing text")).toBeNull();
  await tick(1);
  expect(screen.getByText("Latest trailing text").tagName).toBe("STRONG");
});

it("formats at the streaming limit, uses plain text over it, and formats the saved final reply immediately", async () => {
  const view = await chat();
  const text = "**" + "x".repeat(STREAMING_MARKDOWN_LIMIT - 4) + "**";
  view.update(text);
  await tick();
  expect(
    view.container.querySelector(".session-reply:last-child .markdown-reply strong")?.textContent,
  ).toBe(text.slice(2, -2));
  vi.mocked(Markdown).mockClear();
  view.update(text + "!");
  expect(view.container.querySelector(".session-reply:last-child .profile-text")?.textContent).toBe(
    text + "!",
  );
  expect(view.container.querySelector(".session-reply:last-child .markdown-reply")).toBeNull();
  await tick();
  expect(Markdown).not.toHaveBeenCalled();
  view.update("**Shorter replacement**");
  await tick();
  expect(view.container.querySelector(".session-reply:last-child .profile-text")?.textContent).toBe(
    "**Shorter replacement**",
  );
  expect(Markdown).not.toHaveBeenCalled();
  view.update(text + "!", false);
  expect(
    view.container.querySelector(".session-reply:last-child .markdown-reply strong")?.textContent,
  ).toBe(text.slice(2, -2));
  expect(Markdown).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
});

it("cancels the streaming timer on unmount and starts the next turn without stale text", async () => {
  const view = await chat();
  view.update("**First turn**");
  await tick();
  view.update("**Saved first turn**", false);
  view.update("**Next turn**");
  expect(view.container.querySelector(".session-reply:last-child")?.textContent).not.toContain(
    "First turn",
  );
  await tick();
  expect(screen.getByText("Next turn").tagName).toBe("STRONG");
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
