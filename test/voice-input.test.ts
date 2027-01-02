// @vitest-environment jsdom
import { createElement, StrictMode, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { MAX_MESSAGE_TEXT, type Session } from "../src/sessions/session.js";
import { deferred, savedAgent } from "./agent-fixtures.js";

type Result = { isFinal: boolean; 0: { transcript: string } };
type ResultEvent = { resultIndex: number; results: Result[] };
class FakeRecognition {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = "";
  onresult: ((event: ResultEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  constructor() {
    FakeRecognition.instances.push(this);
  }
  result(results: Result[], resultIndex = 0) {
    act(() => this.onresult?.({ results, resultIndex }));
  }
  error(error: string) {
    act(() => this.onerror?.({ error }));
  }
  end() {
    act(() => this.onend?.());
  }
}
const final = (transcript: string): Result => ({ isFinal: true, 0: { transcript } });
const interim = (transcript: string): Result => ({ isFinal: false, 0: { transcript } });
const s = S.sessions.voice;
let Composer: typeof import("../ui/src/sessions/session-chat").Composer;
let SessionChat: typeof import("../ui/src/sessions/session-chat").SessionChat;
let SessionLauncher: typeof import("../ui/src/sessions/session-launcher").SessionLauncher;
beforeEach(async () => {
  vi.resetModules();
  ({ Composer, SessionChat } = await import("../ui/src/sessions/session-chat"));
  ({ SessionLauncher } = await import("../ui/src/sessions/session-launcher"));
  FakeRecognition.instances = [];
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  vi.stubGlobal("webkitSpeechRecognition", undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const textarea = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: S.sessions.message });
const recognizer = () => FakeRecognition.instances.at(-1)!;
const status = () =>
  screen.getAllByRole("status").find((element) => element.classList.contains("sr-only"))!;
function composer(value = "") {
  const onSend = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true);
  const props = { disabled: false, imagesSupported: true, onSend };
  const view = render(createElement(Composer, props));
  if (value) fireEvent.change(textarea(), { target: { value } });
  return { ...view, props, onSend, user: userEvent.setup() };
}
async function start(
  user: ReturnType<typeof userEvent.setup>,
  position = textarea().value.length,
  end = position,
) {
  textarea().focus();
  textarea().setSelectionRange(position, end);
  await user.click(button(s.label));
  return recognizer();
}

it("hides voice input when neither API constructor exists", () => {
  vi.stubGlobal("SpeechRecognition", undefined);
  composer();
  expect(screen.queryByRole("button", { name: s.label })).toBeNull();
  expect(screen.queryByText(s.unavailable)).toBeNull();
  expect(FakeRecognition.instances).toHaveLength(0);
});
it.each(["SpeechRecognition", "webkitSpeechRecognition"])(
  "uses %s and places the mic beside Attach image",
  async (name) => {
    vi.stubGlobal("SpeechRecognition", undefined);
    vi.stubGlobal(name, FakeRecognition);
    const f = composer();
    expect(button(S.sessions.images.attach).nextElementSibling).toBe(button(s.label));
    expect(button(s.label).querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(button(s.label).getAttribute("aria-pressed")).toBe("false");
    const r = await start(f.user);
    expect(r.start).toHaveBeenCalledOnce();
    expect(r.continuous).toBe(true);
    expect(r.interimResults).toBe(true);
    expect(r.lang).toBe(navigator.language);
  },
);
it("prefers the standard constructor and falls back to en-US for an empty language", async () => {
  const prefixed = vi.fn();
  vi.stubGlobal("webkitSpeechRecognition", prefixed);
  vi.spyOn(navigator, "language", "get").mockReturnValue("");
  const f = composer();
  expect((await start(f.user)).lang).toBe("en-US");
  expect(prefixed).not.toHaveBeenCalled();
});
it("starts and stops, shows only interim text in the indicator, and announces each transition once", async () => {
  const f = composer();
  const announcements: string[] = [];
  const live = status();
  const observer = new MutationObserver(() => announcements.push(live.textContent ?? ""));
  observer.observe(live, { childList: true, characterData: true, subtree: true });
  try {
    const r = await start(f.user);
    expect(button(s.label).getAttribute("aria-pressed")).toBe("true");
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.textContent).toBe(s.listening);
    expect(
      screen
        .getAllByText(s.listening)
        .some((element) => element.getAttribute("aria-hidden") === "true"),
    ).toBe(true);
    expect(document.querySelector(".session-pulse")?.getAttribute("aria-hidden")).toBe("true");
    r.result([interim("A partial phrase")]);
    expect(screen.getByText("A partial phrase").closest('[aria-live="polite"]')).toBeNull();
    expect(textarea().value).toBe("");
    r.result([interim("A changed phrase")]);
    expect(screen.queryByText("A partial phrase")).toBeNull();
    expect(screen.getByText("A changed phrase")).toBeTruthy();
    await f.user.click(button(s.label));
    expect(r.stop).toHaveBeenCalledOnce();
    expect(r.abort).not.toHaveBeenCalled();
    expect(button(s.label).getAttribute("aria-pressed")).toBe("true");
    expect(button(s.label).disabled).toBe(true);
    await f.user.click(button(s.label));
    expect(r.stop).toHaveBeenCalledOnce();
    r.end();
    expect(button(s.label).disabled).toBe(false);
    expect(button(s.label).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText("A changed phrase")).toBeNull();
    expect(document.querySelector(".session-pulse")).toBeNull();
    await act(async () => {});
    expect(announcements).toEqual([s.listening, s.stopped]);
    await start(f.user);
    expect(FakeRecognition.instances).toHaveLength(2);
  } finally {
    observer.disconnect();
  }
});
it.each([
  { value: "", from: 0, to: 0, spoken: "Hello", expected: "Hello", caret: 5 },
  { value: "Hello", from: 5, to: 5, spoken: "world", expected: "Hello world", caret: 11 },
  { value: "Hello ", from: 6, to: 6, spoken: "world", expected: "Hello world", caret: 11 },
  { value: "Hello\n", from: 6, to: 6, spoken: "world", expected: "Hello\nworld", caret: 11 },
  { value: "Hello\t", from: 6, to: 6, spoken: "world", expected: "Hello\tworld", caret: 11 },
  {
    value: "Hello old world",
    from: 6,
    to: 9,
    spoken: "new",
    expected: "Hello new world",
    caret: 9,
  },
  { value: "old", from: 0, to: 3, spoken: "new", expected: "new", caret: 3 },
  { value: "suffix", from: 0, to: 0, spoken: "prefix", expected: "prefixsuffix", caret: 6 },
  { value: "abcd", from: 2, to: 2, spoken: " X ", expected: "ab Xcd", caret: 4 },
])(
  "inserts '$spoken' into '$value' at [$from, $to] without moving focus and updates the caret",
  async ({ value, from, to, spoken, expected, caret }) => {
    const f = composer(value);
    const r = await start(f.user, from, to);
    r.result([final(spoken)]);
    expect(textarea().value).toBe(expected);
    expect(document.activeElement).toBe(button(s.label));
    expect(textarea().selectionStart).toBe(caret);
    expect(textarea().selectionEnd).toBe(caret);
    await f.user.click(button(S.sessions.send));
    expect(f.onSend).toHaveBeenCalledExactlyOnceWith(expected);
  },
);
it("uses the controlled composer's setter and keeps successive finals in order without duplicates", async () => {
  const changed = vi.fn();
  function Controlled() {
    const [value, setValue] = useState("One");
    return createElement(Composer, {
      disabled: false,
      value,
      onChange: (next) => {
        changed(next);
        setValue(next);
      },
      onSend: async () => true,
    });
  }
  render(createElement(Controlled));
  const r = await start(userEvent.setup());
  r.result([final("two"), interim("maybe")]);
  expect(textarea().value).toBe("One two");
  expect(screen.getByText("maybe")).toBeTruthy();
  r.result([final("two"), final("three")], 1);
  r.result([final("two"), final("three")]);
  expect(textarea().value).toBe("One two three");
  expect(changed.mock.calls).toEqual([["One two"], ["One two three"]]);
  expect(textarea().selectionStart).toBe(13);
});
it("handles multiple results in one React batch and user edits during listening", async () => {
  const f = composer();
  const r = await start(f.user);
  act(() => {
    r.onresult?.({ resultIndex: 0, results: [final("One")] });
    r.onresult?.({ resultIndex: 1, results: [final("One"), final("two")] });
  });
  expect(textarea().value).toBe("One two");
  await f.user.type(textarea(), " typed");
  r.result([final("One"), final("two"), final("three")], 2);
  expect(textarea().value).toBe("One two typed three");
});
it("cuts insertion to the existing limit, preserving the suffix and announcing what did not fit", async () => {
  const value = "x".repeat(MAX_MESSAGE_TEXT - 4) + "end";
  const f = composer(value);
  expect(textarea().maxLength).toBe(MAX_MESSAGE_TEXT);
  const r = await start(f.user, 1, 5);
  r.result([final("abcdef")]);
  expect(textarea().value).toBe("x abcd" + value.slice(5));
  expect(textarea().value.length).toBe(MAX_MESSAGE_TEXT);
  expect(textarea().selectionStart).toBe(6);
  const message = screen.getByText(s.truncated);
  expect(message.getAttribute("role")).toBe("status");
  expect(message.getAttribute("aria-live")).toBe("polite");
  r.end();
  expect(status().textContent).toBe(s.stopped);
});
it.each([0, 1, 4])(
  "respects a remaining capacity of %s without exceeding the limit",
  async (room) => {
    const value = "x".repeat(MAX_MESSAGE_TEXT - room);
    const f = composer(value);
    const r = await start(f.user);
    r.result([final("abc")]);
    expect(textarea().value).toBe(room === 4 ? `${value} abc` : value);
    expect(textarea().value.length).toBe(room === 4 ? MAX_MESSAGE_TEXT : value.length);
    expect(!!screen.queryByText(s.truncated)).toBe(room !== 4);
  },
);
it("does not split a surrogate pair at the limit or insert whitespace-only transcripts", async () => {
  const value = "x".repeat(MAX_MESSAGE_TEXT - 2);
  const f = composer(value);
  const r = await start(f.user);
  r.result([final(" \n ")]);
  expect(textarea().value).toBe(value);
  r.result([final(" \n "), final("🙂")], 1);
  expect(textarea().value).toBe(value);
  expect(textarea().selectionStart).toBe(value.length);
  expect(screen.getByText(s.truncated)).toBeTruthy();
});
it.each([
  "not-allowed",
  "service-not-allowed",
  "network",
  "audio-capture",
  "language-not-supported",
])("stops on %s and hides voice input across remounts for the app session", async (error) => {
  const f = composer("Keep");
  const liveRegions = screen.getAllByRole("status");
  const r = await start(f.user);
  r.result([interim("pending")]);
  r.error(error);
  expect(r.stop).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: s.label })).toBeNull();
  expect(screen.getAllByText(s.unavailable)).toHaveLength(1);
  expect(liveRegions).toContain(screen.getByText(s.unavailable));
  expect(screen.getByText(s.unavailable).getAttribute("aria-live")).toBe("polite");
  expect(screen.queryByText("pending")).toBeNull();
  r.result([final("late")]);
  r.end();
  expect(textarea().value).toBe("Keep");
  expect(screen.queryByText(s.stopped)).toBeNull();
  f.unmount();
  composer();
  expect(screen.queryByRole("button", { name: s.label })).toBeNull();
  expect(screen.queryByText(s.unavailable)).toBeNull();
});
it("updates every mounted composer when a fatal error disables voice input", async () => {
  const f = composer();
  const r = await start(f.user);
  render(createElement(Composer, { disabled: false, onSend: async () => true }));
  const mics = screen.getAllByRole("button", { name: s.label });
  expect(mics).toHaveLength(2);
  mics[1].focus();
  r.error("network");
  expect(document.activeElement).toBe(
    screen.getAllByRole("textbox", { name: S.sessions.message })[1],
  );
  expect(screen.queryByRole("button", { name: s.label })).toBeNull();
});
it("keeps the button after no-speech and clears the message on retry", async () => {
  const f = composer();
  const r = await start(f.user);
  r.error("no-speech");
  r.end();
  expect(r.stop).toHaveBeenCalledOnce();
  expect(screen.getByText(s.noSpeech)).toBeTruthy();
  expect(button(s.label).getAttribute("aria-pressed")).toBe("false");
  await start(f.user);
  expect(screen.queryByText(s.noSpeech)).toBeNull();
  expect(FakeRecognition.instances).toHaveLength(2);
});
it("handles aborted silently and allows retry", async () => {
  const f = composer();
  const r = await start(f.user);
  r.error("aborted");
  r.end();
  expect(screen.queryByText(s.noSpeech)).toBeNull();
  expect(screen.queryByText(s.unavailable)).toBeNull();
  expect(status().textContent).toBe("");
  expect(button(s.label).disabled).toBe(false);
});
it("handles a synchronous start failure with the same polite unavailable state", async () => {
  class FailingRecognition extends FakeRecognition {
    override start = vi.fn(() => {
      throw new DOMException("fixture", "NotAllowedError");
    });
  }
  vi.stubGlobal("SpeechRecognition", FailingRecognition);
  const f = composer();
  await start(f.user);
  expect(screen.getByText(s.unavailable)).toBeTruthy();
  expect(screen.queryByRole("button", { name: s.label })).toBeNull();
  expect(recognizer().stop).toHaveBeenCalledOnce();
});
it("aborts on unmount, detaches handlers, and ignores already queued callbacks", async () => {
  const f = composer();
  const r = await start(f.user);
  const result = r.onresult!;
  const error = r.onerror!;
  f.unmount();
  expect(r.abort).toHaveBeenCalledOnce();
  expect(r.stop).not.toHaveBeenCalled();
  expect(r.onresult).toBeNull();
  expect(r.onerror).toBeNull();
  expect(r.onend).toBeNull();
  composer("New draft");
  act(() => {
    result({ resultIndex: 0, results: [final("late")] });
    error({ error: "network" });
  });
  expect(textarea().value).toBe("New draft");
  expect(button(s.label)).toBeTruthy();
});
it.each(["hashchange", "popstate"])("aborts on route changes via %s", async (event) => {
  const f = composer("Keep");
  const r = await start(f.user);
  fireEvent(window, new Event(event));
  expect(r.abort).toHaveBeenCalledOnce();
  expect(r.stop).not.toHaveBeenCalled();
  expect(button(s.label).getAttribute("aria-pressed")).toBe("false");
  r.result([final("late")]);
  expect(textarea().value).toBe("Keep");
  f.unmount();
  expect(r.abort).toHaveBeenCalledOnce();
});
it("works under StrictMode without creating a recognizer until requested", async () => {
  const view = render(
    createElement(
      StrictMode,
      null,
      createElement(Composer, { disabled: false, onSend: async () => true }),
    ),
  );
  expect(FakeRecognition.instances).toHaveLength(0);
  await start(userEvent.setup());
  expect(FakeRecognition.instances).toHaveLength(1);
  view.unmount();
  expect(recognizer().abort).toHaveBeenCalledOnce();
});
it("accepts final results flushed by a manual stop until onend", async () => {
  const f = composer("One");
  const r = await start(f.user);
  await f.user.click(button(s.label));
  r.result([final("two")]);
  r.end();
  expect(textarea().value).toBe("One two");
});
it.each(["click", "Enter"])(
  "stops before sending via %s, disables while pending, and ignores late results",
  async (method) => {
    const f = composer("Send this");
    const pending = deferred<boolean>();
    f.onSend.mockReturnValue(pending.promise);
    const r = await start(f.user);
    if (method === "click") await f.user.click(button(S.sessions.send));
    else fireEvent.keyDown(textarea(), { key: "Enter" });
    expect(r.stop).toHaveBeenCalledOnce();
    expect(r.stop.mock.invocationCallOrder[0]).toBeLessThan(f.onSend.mock.invocationCallOrder[0]);
    expect(f.onSend).toHaveBeenCalledExactlyOnceWith("Send this");
    expect(button(s.label).disabled).toBe(true);
    r.result([final("late")]);
    r.end();
    expect(button(s.label).disabled).toBe(true);
    await act(async () => pending.resolve(true));
    r.result([final("later")]);
    expect(textarea().value).toBe("");
    expect(button(s.label).disabled).toBe(false);
  },
);
it("stops and ignores incoming text when an active composer becomes disabled", async () => {
  const f = composer("Keep");
  const r = await start(f.user);
  f.rerender(createElement(Composer, { ...f.props, disabled: true }));
  expect(r.stop).toHaveBeenCalledOnce();
  expect(button(s.label).disabled).toBe(true);
  r.result([final("late")]);
  expect(textarea().value).toBe("Keep");
});
it("disables voice input while a chat reply is streaming", () => {
  const createdAt = "2026-01-01T00:00:00.000Z";
  const session: Session = {
    id: "session",
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    title: "Chat",
    createdAt,
    updatedAt: createdAt,
    messages: [],
  };
  render(
    createElement(SessionChat, {
      session,
      agent: savedAgent(),
      agentsReady: true,
      sending: false,
      turn: { running: true, text: "" },
      onSend: async () => true,
      error: false,
    }),
  );
  expect(button(s.label).disabled).toBe(true);
  fireEvent.click(button(s.label));
  expect(FakeRecognition.instances).toHaveLength(0);
});
it("dictates in the controlled launcher and stops before launching a session", async () => {
  const onSend = vi.fn(async () => true);
  const props = {
    agents: [savedAgent()],
    projects: [],
    templates: [],
    loading: false,
    resourcesError: false,
    sending: false,
    onSend,
  };
  const view = render(createElement(SessionLauncher, props));
  const user = userEvent.setup();
  await user.selectOptions(screen.getByRole("combobox", { name: S.sessions.agent }), "ada");
  const r = await start(user);
  r.result([final("A new session")]);
  await user.click(button(S.sessions.send));
  expect(onSend).toHaveBeenCalledExactlyOnceWith({ agentId: "ada", text: "A new session" });
  expect(r.stop.mock.invocationCallOrder[0]).toBeLessThan(onSend.mock.invocationCallOrder[0]);
  expect(textarea().value).toBe("");
  r.end();
  view.rerender(createElement(SessionLauncher, { ...props, sending: true }));
  expect(button(s.label).disabled).toBe(true);
});

it.each(["{Enter}", " "])(
  "keeps focus on the mic after a final result so %s stops without sending",
  async (key) => {
    const f = composer();
    button(s.label).focus();
    await f.user.keyboard(key);
    const r = recognizer();
    r.result([final("Keep this draft")]);
    expect(textarea().value).toBe("Keep this draft");
    expect(document.activeElement).toBe(button(s.label));
    await f.user.keyboard(key);
    expect(r.stop).toHaveBeenCalledOnce();
    expect(button(s.label).disabled).toBe(true);
    expect(f.onSend).not.toHaveBeenCalled();
  },
);
it("keeps textarea focus and the caret when a result arrives there", async () => {
  const f = composer();
  const r = await start(f.user);
  textarea().focus();
  const focus = vi.spyOn(textarea(), "focus");
  r.result([final("Hello")]);
  expect(document.activeElement).toBe(textarea());
  expect(textarea().selectionStart).toBe(5);
  expect(focus).not.toHaveBeenCalled();
});
it("leaves focus outside the composer when a result arrives", async () => {
  const f = composer();
  const r = await start(f.user);
  const outside = document.createElement("button");
  document.body.append(outside);
  try {
    outside.focus();
    r.result([final("Hello")]);
    expect(document.activeElement).toBe(outside);
    expect(textarea().selectionStart).toBe(5);
  } finally {
    outside.remove();
  }
});
it.each(["mic", "attach", "textarea", "outside"])(
  "handles fatal network errors with focus on %s",
  async (target) => {
    const f = composer();
    const r = await start(f.user);
    const mic = button(s.label);
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      const focused =
        target === "mic"
          ? mic
          : target === "attach"
            ? button(S.sessions.images.attach)
            : target === "textarea"
              ? textarea()
              : outside;
      focused.focus();
      const focus = vi.spyOn(textarea(), "focus");
      let micPresentOnFocus = false;
      textarea().addEventListener("focus", () => {
        micPresentOnFocus = mic.isConnected;
      });
      r.error("network");
      expect(screen.queryByRole("button", { name: s.label })).toBeNull();
      expect(document.activeElement).toBe(target === "outside" ? outside : textarea());
      if (target === "outside") expect(focus).not.toHaveBeenCalled();
      else if (target !== "textarea") expect(micPresentOnFocus).toBe(true);
    } finally {
      outside.remove();
    }
  },
);
it.each(["bad-grammar", "phrases-not-supported", "unknown-error"])(
  "shows a retryable generic message for %s",
  async (error) => {
    const f = composer();
    const r = await start(f.user);
    r.error(error);
    expect(screen.getByText(s.error)).toBeTruthy();
    expect(screen.queryByText(s.unavailable)).toBeNull();
    expect(button(s.label).disabled).toBe(true);
    r.end();
    expect(button(s.label).disabled).toBe(false);
    await start(f.user);
    expect(screen.queryByText(s.error)).toBeNull();
  },
);
it.each(["edit", "send"])("clears the voice message on %s", async (action) => {
  const f = composer("Draft");
  const r = await start(f.user);
  r.error("network");
  r.end();
  expect(screen.getByText(s.unavailable)).toBeTruthy();
  if (action === "edit") await f.user.type(textarea(), " changed");
  else {
    const pending = deferred<boolean>();
    f.onSend.mockReturnValue(pending.promise);
    await f.user.click(button(S.sessions.send));
    expect(screen.queryByText(s.unavailable)).toBeNull();
    await act(async () => pending.resolve(true));
  }
  expect(screen.queryByText(s.unavailable)).toBeNull();
});
it("clears a voice message when controlled text changes", async () => {
  const props = { disabled: false, value: "Draft", onSend: async () => true };
  const view = render(createElement(Composer, props));
  const r = await start(userEvent.setup());
  r.error("no-speech");
  r.end();
  expect(screen.getByText(s.noSpeech)).toBeTruthy();
  view.rerender(createElement(Composer, { ...props, value: "Replacement" }));
  expect(screen.queryByText(s.noSpeech)).toBeNull();
});
it("clears truncation when a later dictated result fits", async () => {
  const f = composer("x".repeat(MAX_MESSAGE_TEXT - 2));
  const r = await start(f.user);
  r.result([final("long")]);
  expect(screen.getByText(s.truncated)).toBeTruthy();
  textarea().setSelectionRange(0, 5);
  fireEvent.select(textarea());
  r.result([final("long"), final("short")], 1);
  expect(screen.queryByText(s.truncated)).toBeNull();
});

it("keeps the mic disabled if an error arrives while stopping", async () => {
  const f = composer();
  const r = await start(f.user);
  await f.user.click(button(s.label));
  r.error("bad-grammar");
  expect(button(s.label).disabled).toBe(true);
  expect(r.stop).toHaveBeenCalledOnce();
  r.end();
  expect(button(s.label).disabled).toBe(false);
});
