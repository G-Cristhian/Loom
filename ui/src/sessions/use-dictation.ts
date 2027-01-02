import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { S } from "../../../src/strings";

type SpeechResult = { isFinal: boolean; 0: { transcript: string } };
type SpeechEvent = { resultIndex: number; results: ArrayLike<SpeechResult> };
type Recognizer = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognizer;
  webkitSpeechRecognition?: new () => Recognizer;
};
type ListeningSession = {
  recognizer: Recognizer;
  stopping: boolean;
  acceptResults: boolean;
  failed: boolean;
  lastFinal: number;
};

let unavailable = false;
const subscribers = new Set<() => void>();
const subscribe = (listener: () => void) => {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
};
const isUnavailable = () => unavailable;

export function useDictation({
  textarea,
  text,
  onChange,
  maxLength,
  disabled,
}: {
  textarea: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onChange: (text: string) => void;
  maxLength: number;
  disabled: boolean;
}) {
  const subscribeToAvailability = useCallback(
    (listener: () => void) =>
      subscribe(() => {
        const element = textarea.current;
        if (unavailable && element?.form?.contains(document.activeElement)) element.focus();
        listener();
      }),
    [textarea],
  );
  const blocked = useSyncExternalStore(subscribeToAvailability, isUnavailable);
  const speechWindow = window as SpeechWindow;
  const Constructor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
  const available = !!Constructor && !blocked;
  const [listening, setListening] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [interim, setInterim] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [message, setMessage] = useState("");
  const [caret, setCaret] = useState<{ position: number }>();
  const current = useRef({ text, onChange, disabled, maxLength });
  useLayoutEffect(() => {
    if (text !== current.current.text) setMessage("");
    current.current = { text, onChange, disabled, maxLength };
  });
  const active = useRef<ListeningSession | null>(null);
  const selection = useRef({ start: 0, end: 0 });

  function saveSelection() {
    const element = textarea.current;
    if (element) selection.current = { start: element.selectionStart, end: element.selectionEnd };
  }
  useLayoutEffect(() => {
    if (!caret || current.current.disabled) return;
    textarea.current?.setSelectionRange(caret.position, caret.position);
    selection.current = { start: caret.position, end: caret.position };
  }, [caret, textarea]);

  function finish(session: ListeningSession) {
    if (active.current !== session) return;
    active.current = null;
    setListening(false);
    setStopping(false);
    setInterim("");
    if (!session.failed) setAnnouncement(S.sessions.voice.stopped);
  }
  function stop(discardResults = false) {
    const session = active.current;
    if (!session) return;
    if (discardResults) session.acceptResults = false;
    if (session.stopping) return;
    session.stopping = true;
    setStopping(true);
    try {
      session.recognizer.stop();
    } catch {
      finish(session);
    }
  }
  useEffect(() => {
    function abort() {
      const session = active.current;
      if (!session) return false;
      active.current = null;
      session.recognizer.onresult = session.recognizer.onerror = session.recognizer.onend = null;
      try {
        session.recognizer.abort();
      } catch {}
      return true;
    }
    function routeChanged() {
      if (abort()) {
        setListening(false);
        setStopping(false);
        setInterim("");
        setAnnouncement(S.sessions.voice.stopped);
      }
    }
    window.addEventListener("hashchange", routeChanged);
    window.addEventListener("popstate", routeChanged);
    return () => {
      window.removeEventListener("hashchange", routeChanged);
      window.removeEventListener("popstate", routeChanged);
      abort();
    };
  }, []);
  useEffect(() => {
    if (disabled || blocked) stop(true);
  }, [disabled, blocked]);

  function start() {
    if (
      !Constructor ||
      unavailable ||
      current.current.disabled ||
      active.current ||
      !textarea.current
    )
      return;
    saveSelection();
    setMessage("");
    setInterim("");
    function fail(error: string) {
      const session = active.current;
      if (session) {
        session.failed = true;
        session.acceptResults = false;
      }
      setListening(false);
      setInterim("");
      setAnnouncement("");
      if (error !== "aborted") {
        const fatal = [
          "not-allowed",
          "service-not-allowed",
          "network",
          "audio-capture",
          "language-not-supported",
        ].includes(error);
        setMessage(
          fatal
            ? S.sessions.voice.unavailable
            : error === "no-speech"
              ? S.sessions.voice.noSpeech
              : S.sessions.voice.error,
        );
        if (fatal) {
          unavailable = true;
          subscribers.forEach((listener) => listener());
        }
      }
      stop(true);
    }
    try {
      const recognizer = new Constructor();
      const session: ListeningSession = {
        recognizer,
        stopping: false,
        acceptResults: true,
        failed: false,
        lastFinal: -1,
      };
      active.current = session;
      recognizer.continuous = true;
      recognizer.interimResults = true;
      recognizer.lang = navigator.language || "en-US";
      recognizer.onend = () => finish(session);
      recognizer.onerror = ({ error }) => {
        if (active.current === session) fail(error);
      };
      recognizer.onresult = (event) => {
        if (active.current !== session || !session.acceptResults || current.current.disabled)
          return;
        const finals: string[] = [];
        const pending: string[] = [];
        for (let index = 0; index < event.results.length; index++) {
          const result = event.results[index];
          if (!result.isFinal) pending.push(result[0].transcript);
          else if (index > session.lastFinal) {
            finals.push(result[0].transcript.trim());
            session.lastFinal = index;
          }
        }
        setInterim(pending.join(" "));
        const spoken = finals.filter(Boolean).join(" ");
        if (!spoken) return;
        const { text: value, maxLength: limit, onChange: change } = current.current;
        const start = Math.min(selection.current.start, value.length);
        const end = Math.min(selection.current.end, value.length);
        const before = value.slice(0, start);
        const after = value.slice(end);
        const insert = (before && !/\s$/.test(before) ? " " : "") + spoken;
        const room = Math.max(0, limit - before.length - after.length);
        const fitted = insert.slice(0, room).replace(/[\uD800-\uDBFF]$/, "");
        setMessage(fitted.length < insert.length ? S.sessions.voice.truncated : "");
        if (!fitted.trim()) return;
        const next = before + fitted + after;
        const position = start + fitted.length;
        selection.current = { start: position, end: position };
        current.current.text = next;
        change(next);
        setCaret({ position });
      };
      setListening(true);
      setAnnouncement(S.sessions.voice.listening);
      recognizer.start();
    } catch {
      fail("not-allowed");
    }
  }
  return {
    available,
    listening,
    disabled: disabled || stopping,
    interim,
    announcement,
    message,
    start,
    stop,
    saveSelection,
    clearMessage: () => setMessage(""),
  };
}
