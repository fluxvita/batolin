// The hub.moved a hub shows at GET /lan/moved (5.11 "地址变了"), in its directory: a new hub's
// after a hand-over, and, when it was handed back to the machine it came from, the same content
// signed `also` by the key of the hub that machine had before (hand-back.ts).

import { createPrivateKey, sign } from "node:crypto";
import { join } from "node:path";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { type Moved, movedPreimage } from "./moved.ts";

/** The new hub's hub.moved, in its directory (GET /lan/moved). */
export const MOVED_FILE = "moved.json";

/** hub.moved as a hub keeps and shows it: `also`, the same content signed by an earlier key. */
export interface KeptMoved extends Moved {
  also?: Moved[];
}

/** moved.json in the hub's directory `dir`; null when none, or not of its form. */
export function readKeptMoved(dir: string): KeptMoved | null {
  try {
    const m = JSON.parse(readOwnFile(join(dir, MOVED_FILE)) ?? "null") as KeptMoved | null;
    if (typeof m?.content !== "string" || typeof m.signature !== "string") return null;
    const also = (Array.isArray(m.also) ? m.also : []).filter(
      (a) => typeof a?.content === "string" && typeof a.signature === "string",
    );
    return {
      content: m.content,
      signature: m.signature,
      ...(also.length === 0 ? {} : { also }),
    };
  } catch {
    return null;
  }
}

/** moved.json written with the current hub's hub.moved; what was signed `also` for it is kept. */
export function keepMoved(dir: string, moved: Moved): void {
  const had = readKeptMoved(dir);
  const also = had?.content === moved.content ? had.also : undefined;
  const next: KeptMoved = {
    content: moved.content,
    signature: moved.signature,
    ...(also === undefined ? {} : { also }),
  };
  replaceOwnFile(dir, MOVED_FILE, `${JSON.stringify(next)}\n`);
}

/** The very bytes of `moved`'s content, signed with another key (PKCS#8 PEM). */
export function signSame(keyPem: string, moved: Moved): Moved {
  const signature = sign("sha256", movedPreimage(Buffer.from(moved.content, "base64url")), {
    key: createPrivateKey(keyPem),
    dsaEncoding: "ieee-p1363",
  });
  return { content: moved.content, signature: signature.toString("base64url") };
}

/** The content's exp (Unix seconds); 0 when it has none to read. */
export const expOf = (moved: Moved): number => timeOf(moved, "exp");
/** The content's at (Unix seconds), when the network moved; 0 when it has none to read. */
export const atOf = (moved: Moved): number => timeOf(moved, "at");

function timeOf(moved: Moved, name: "at" | "exp"): number {
  try {
    const c = JSON.parse(Buffer.from(moved.content, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    const v = c[name];
    return typeof v === "number" ? v : 0;
  } catch {
    return 0;
  }
}
