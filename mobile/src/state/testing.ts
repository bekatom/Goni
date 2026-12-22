import type { Message } from "@/lib/types";

/** A message of mine, for tests. */
export const message = (over: Partial<Message> = {}): Message => ({
  id: "1",
  roomId: "r",
  author: { kind: "me" },
  body: "hello",
  createdAt: 1,
  status: "complete",
  steps: [],
  error: null,
  hops: 0,
  errorAction: null,
  threadId: null,
  replyCount: 0,
  lastReplyAt: null,
  attachments: [],
  scheduleId: null,
  scheduleTitle: null,
  pinnedAt: null,
  artifacts: [],
  effort: null,
  todos: [],
  ...over,
});
