// A request the batolin that runs does not know, because it is of an earlier version than this
// command: said with what to do.

import { RequestError } from "../client.ts";

/** `err`, or, for a request not known there, that it is older and how it is replaced. */
export function olderProcess(err: RequestError): RequestError {
  if (err.code !== "unknown_op") return err;
  return new RequestError({
    code: "unknown_op",
    message:
      "the batolin that runs is older than this command and cannot do this: batolin start replaces it",
  });
}
