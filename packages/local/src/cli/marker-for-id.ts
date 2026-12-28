// A message's marker given for its id (4.6): the local process says which message's it is; the command
// line, the command to run instead.

import { RequestError } from "../client.ts";

/** `err`, with `batolin <command> <id>` for the id when it names the message meant. */
export function withCommand(err: unknown, command: string): unknown {
  if (!(err instanceof RequestError) || err.code !== "not_found") return err;
  const { id } = err.details;
  if (typeof id !== "string" || !err.message.endsWith(`: ${id}`)) return err;
  const said = err.message.slice(0, -id.length);
  return new RequestError({ code: err.code, message: `${said}batolin ${command} ${id}`, id });
}
