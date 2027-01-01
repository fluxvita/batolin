// Loaded by the processes of a device that is gone right after its hub ended the connection
// (Device.also): it answers the close, its system goes on answering for it, and its side of the
// connection is never ended (#1249). Its connections made afterwards are the same.

import { ClientRequest } from "node:http";
import type { Socket } from "node:net";

const emit = ClientRequest.prototype.emit;
ClientRequest.prototype.emit = function (this: ClientRequest, event: string, ...args: unknown[]) {
  if (event === "upgrade") {
    const socket = args[1] as Socket;
    Object.assign(socket, { allowHalfOpen: true, end: () => socket, destroy: () => socket });
  }
  return emit.call(this, event, ...args);
} as typeof emit;
