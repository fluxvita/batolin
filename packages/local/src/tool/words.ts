// What batolin's tool says of itself (4.13 "MCP 工具", 4.11 "dsh"; decisions 0039, 0056): the same
// words for `batolin mcp` and for the tool of batolin's dsh plugin, so that a session does the same
// with either. How to use it well is in the guide; here, what each parameter is.

/** The longest a call waits for batolin. */
export const TOOL_TIMEOUT_MS = 30_000;

/** What each parameter is, by its name; those a tool does not have are left out of it. */
export const PARAMETERS = {
  seat: "join: a short name you choose yourself, or <line>:<name> when your user named both.",
  new_line: "join: make the line when it is not there; only when your user wants a new one.",
  to: "send: a seat name, a subject, or me: your user, who reads it later, on batolin's page. When they are not at this session (they said they are going, or a message began this turn), send to me before your turn ends, without being asked to: you need something only they know or decide (mark question), the work they asked for is done (mark done), or something went wrong. One message, no progress. Not when they have just typed here, and not for work another seat gave you: answer that seat. For what cannot be undone, spends money or gives something out, ask in the session and send only that a question waits there.",
  id: "reply: the id of the message answered: in its first line, after batolin reply. Never the marker after <<<.",
  text: "send and reply: the message's text.",
  mark: "send and reply: what this message is. question: you need an answer; done: what you were asked is finished; progress: on the way, not finished.",
  notify:
    "send, to a seat: a message tells you when it has answered, or has finished without an answer. Then you need not wait: end your turn, or go on with other work.",
} as const;
