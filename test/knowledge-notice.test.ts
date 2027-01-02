// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { compareSessions } from "../src/sessions/compare-sessions.js";
import { continuationContext } from "../src/sessions/session-continuation.js";
import { sessionMarkdown, sessionShareParts } from "../src/sessions/session-export.js";
import {
  foldSessionSearchText,
  matchSessionSearch,
  sessionSearchDocument,
} from "../src/sessions/session-search.js";
import { MAX_SESSION_MESSAGES, sessionAtLimit, sessionSummary } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { SessionChat } from "../ui/src/sessions/session-chat";
import { sessionHtml, sharedSessionHtml } from "../ui/src/sessions/session-export-html";
import { savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";
import { exportNow, exportSession } from "./session-export-fixtures.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function fixture(count = 3) {
  const plain = exportSession();
  plain.messages = plain.messages.slice(0, 2);
  const notice = {
    id: "knowledge-notice",
    role: "notice" as const,
    text: S.knowledgePrompt.retrieved(count),
    createdAt: plain.createdAt,
  };
  return {
    plain,
    notice,
    session: { ...plain, messages: [plain.messages[0], notice, plain.messages[1]] },
  };
}

it.each([1, 3, 5])(
  "renders the %i-chunk indicator as a normal notice and omits it without a notice",
  async (count) => {
    const agent = savedAgent(),
      f = await installFakeBridge([agent]);
    const { plain, notice, session } = fixture(count);
    const props = {
      agent,
      agentsReady: true,
      sending: false,
      error: false,
      onSend: vi.fn(async () => true),
    };
    const view = render(createElement(SessionChat, { ...props, session }));
    const feed = within(screen.getByRole("log", { name: S.sessions.feed }));
    const indicator = feed.getByText(notice.text);
    expect(indicator.tagName).toBe("P");
    expect(indicator.classList.contains("text-muted-foreground")).toBe(true);
    expect(indicator.getAttribute("title")).toBe(notice.text);
    expect(feed.getAllByText(notice.text)).toHaveLength(1);
    view.rerender(createElement(SessionChat, { ...props, session: plain }));
    expect(feed.queryByText(notice.text)).toBeNull();
    f.sessionRunner.stopAll();
  },
);

it("omits the knowledge notice from continuation context", () => {
  const { plain, session } = fixture();
  expect(continuationContext(session)).toBe(continuationContext(plain));
});

it("exports the knowledge indicator as notice text in Markdown and HTML", () => {
  const { session, notice } = fixture();
  expect(sessionMarkdown(session, exportNow)).toContain(`*${notice.text}*`);
  const document = new DOMParser().parseFromString(sessionHtml(session, exportNow), "text/html");
  expect(document.querySelector("p.plain > em")?.textContent).toBe(notice.text);
});

it("keeps knowledge notices out of shared conversations and comparisons", () => {
  const { plain, session } = fixture();
  expect(sessionShareParts(session)).toEqual(sessionShareParts(plain));
  expect(sharedSessionHtml(session)).toBe(sharedSessionHtml(plain));
  expect(compareSessions(session, plain)).toEqual(compareSessions(plain, plain));
});

it("keeps knowledge notices out of search matches, previews and run summaries", () => {
  const { plain, session, notice } = fixture();
  expect(sessionSearchDocument(session)).toEqual(sessionSearchDocument(plain));
  expect(
    matchSessionSearch(sessionSearchDocument(session), foldSessionSearchText(notice.text)),
  ).toBeUndefined();
  expect(sessionSummary(session)).toEqual(sessionSummary(plain));
});

it("counts the knowledge notice toward the existing session limit", () => {
  const { plain, notice } = fixture();
  plain.messages = Array.from({ length: MAX_SESSION_MESSAGES - 2 }, (_, index) => ({
    ...plain.messages[0],
    id: `message-${index}`,
  }));
  expect(sessionAtLimit(plain)).toBe(false);
  expect(sessionAtLimit({ ...plain, messages: [...plain.messages, notice] })).toBe(true);
});
