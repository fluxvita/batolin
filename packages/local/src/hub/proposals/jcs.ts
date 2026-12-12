// RFC 8785 (JCS): the canonical JSON a proposal's content is (5.10). Objects' members sorted by
// their names' UTF-16 code units, no whitespace, strings with only the escapes JSON.stringify
// gives (ES2015 and later: \b \t \n \f \r \" \\ and \u00XX for the other control characters),
// numbers as ES2015 Number-to-String (String(n), which is exactly that algorithm; -0 is 0).
// What is not JSON is refused, never written: NaN, the infinities, a lone surrogate, undefined,
// functions, symbols, bigints, and objects that are not plain (a Date, a Map, a class instance).

/** A value that cannot be canonicalized: it is not JSON (RFC 8785 3.2.2 says to stop). */
export class JcsError extends Error {}

/** The canonical form of `value`; throws JcsError when it is not JSON. */
export function canonicalize(value: unknown): string {
  return write(value, "");
}

function write(value: unknown, at: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new JcsError(`${at || "/"}: ${value} is not JSON`);
      // String(-0) is "0" already.
      return String(value);
    case "string":
      return string(value, at);
    case "object":
      return Array.isArray(value) ? array(value, at) : object(value, at);
    default:
      throw new JcsError(`${at || "/"}: a ${typeof value} is not JSON`);
  }
}

function string(s: string, at: string): string {
  if (!s.isWellFormed()) throw new JcsError(`${at || "/"}: a lone surrogate is not JSON`);
  return JSON.stringify(s);
}

function array(items: unknown[], at: string): string {
  const out: string[] = [];
  // A hole reads as undefined, refused like it (JSON.stringify would write null).
  for (let i = 0; i < items.length; i++) out.push(write(items[i], `${at}/${i}`));
  return `[${out.join(",")}]`;
}

function object(value: object, at: string): string {
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new JcsError(`${at || "/"}: only plain objects are JSON`);
  }
  // Array.prototype.sort compares strings by UTF-16 code units, as RFC 8785 3.2.3 asks.
  const names = Object.keys(value).sort();
  const out: string[] = [];
  for (const name of names) {
    const where = `${at}/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    out.push(`${string(name, where)}:${write((value as Record<string, unknown>)[name], where)}`);
  }
  return `{${out.join(",")}}`;
}
