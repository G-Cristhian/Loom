import { compareSessions } from "../../../src/sessions/compare-sessions";
import type { Session } from "../../../src/sessions/session";

self.onmessage = (event: MessageEvent<[Session, Session]>) => {
  self.postMessage(compareSessions(...event.data));
};
