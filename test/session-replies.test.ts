import { expect, it } from "vitest";
import { SessionReplies } from "../ui/src/sessions/session-replies";
import type { SessionMessage } from "../src/sessions/session";

const row: SessionMessage = {
  id: "row",
  role: "agent",
  text: "Reply",
  createdAt: "2026-01-01T00:00:00.000Z",
};
it("releases completed live rows after merging without retaining sessions", () => {
  const replies = new SessionReplies();
  for (let i = 0; i < 50; i++) {
    const id = String(i);
    replies.add(id, row);
    replies.add(id, row);
    expect(replies.get(id)).toEqual([row]);
    replies.finish(id);
    expect(replies.get(id)).toBeUndefined();
  }
});
it("keeps terminal rows through all pending reads and releases them after merging", () => {
  const replies = new SessionReplies();
  replies.beginLoad("session");
  replies.add("session", row);
  replies.beginLoad("session");
  replies.finish("session");
  replies.endLoad("session");
  expect(replies.get("session")).toEqual([row]);
  replies.endLoad("session");
  expect(replies.get("session")).toBeUndefined();
});
it("retains a new turn's rows if an older terminal fetch settles during that turn", () => {
  const replies = new SessionReplies();
  replies.beginLoad("session");
  replies.add("session", row);
  replies.finish("session");
  replies.start("session");
  replies.add("session", { ...row, id: "next" });
  replies.endLoad("session");
  expect(replies.get("session")).toHaveLength(2);
  replies.finish("session");
  expect(replies.get("session")).toBeUndefined();
});
