// A strict JSON parser for the files people edit (specification 4.15): the same result as
// JSON.parse for every input JSON.parse accepts, plus what JSON.parse cannot do:
// - a duplicate key (after unescaping) rejects the input, located by its JSON Pointer;
// - a syntax error is located by line and column.
//
// Iterative, with an explicit stack: nesting depth is bounded by memory, not by the call stack,
// so deeply nested valid input gets the same result as JSON.parse. Object members are created
// with defineProperty, so a key such as "__proto__" becomes an own property, as JSON.parse
// makes it, and never touches a prototype.
//
// Pure: no node:net, no node:fs.

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

export type JsonError =
  /** Not JSON: where, by line and column (1-based; the column counts UTF-16 code units). */
  | { kind: "syntax"; message: string; line: number; column: number }
  /** A key that appears twice in one object: the JSON Pointer of the second occurrence. */
  | { kind: "duplicate"; message: string; pointer: string };

export type JsonResult = { ok: true; value: JsonValue } | { ok: false; error: JsonError };

/** Escapes one reference token of a JSON Pointer (RFC 6901). */
export function pointerToken(token: string | number): string {
  return String(token).replaceAll("~", "~0").replaceAll("/", "~1");
}

export function pointerOf(path: readonly (string | number)[]): string {
  return path.map((t) => `/${pointerToken(t)}`).join("");
}

class SyntaxFailure extends Error {
  readonly at: number;
  constructor(message: string, at: number) {
    super(message);
    this.at = at;
  }
}

class DuplicateFailure extends Error {
  readonly pointer: string;
  constructor(message: string, pointer: string) {
    super(message);
    this.pointer = pointer;
  }
}

/** A container being built, with what it still expects. */
type Frame =
  | { kind: "array"; value: JsonValue[] }
  | { kind: "object"; value: Record<string, JsonValue>; keys: Set<string>; key: string | null };

function lineAndColumn(text: string, at: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < at && i < text.length; i++) {
    if (text.charCodeAt(i) === 0x0a) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: at - lineStart + 1 };
}

const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;

export function parseJson(text: string): JsonResult {
  try {
    return { ok: true, value: new Parser(text).parse() };
  } catch (error) {
    if (error instanceof DuplicateFailure) {
      return {
        ok: false,
        error: { kind: "duplicate", message: error.message, pointer: error.pointer },
      };
    }
    if (error instanceof SyntaxFailure) {
      return {
        ok: false,
        error: { kind: "syntax", message: error.message, ...lineAndColumn(text, error.at) },
      };
    }
    throw error;
  }
}

class Parser {
  private readonly text: string;
  private i = 0;
  private readonly stack: Frame[] = [];

  constructor(text: string) {
    this.text = text;
  }

  private fail(message: string, at = this.i): never {
    throw new SyntaxFailure(message, at);
  }

  private ws(): void {
    const t = this.text;
    while (this.i < t.length) {
      const c = t.charCodeAt(this.i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) this.i++;
      else break;
    }
  }

  private describe(at: number): string {
    if (at >= this.text.length) return "the end of the input";
    return JSON.stringify(this.text[at]);
  }

  /**
   * The JSON Pointer of `key` in the object on top of the stack: every container below it
   * contributes the slot being filled (an array's next index, an object's current key).
   */
  private pointer(key: string): string {
    const path: (string | number)[] = [];
    for (let k = 0; k < this.stack.length - 1; k++) {
      const f = this.stack[k] as Frame;
      path.push(f.kind === "array" ? f.value.length : (f.key as string));
    }
    path.push(key);
    return pointerOf(path);
  }

  parse(): JsonValue {
    this.ws();
    let result: JsonValue | undefined;
    // Each turn reads one value (scalars directly, containers by pushing a frame), then attaches
    // finished values to their parent until a container is still open and wants more.
    for (;;) {
      let value: JsonValue | undefined;
      const c = this.text[this.i];
      if (c === "{") {
        this.i++;
        this.ws();
        const frame: Frame = { kind: "object", value: {}, keys: new Set(), key: null };
        if (this.text[this.i] === "}") {
          this.i++;
          value = frame.value;
        } else {
          this.stack.push(frame);
          frame.key = this.readKey(frame);
          continue;
        }
      } else if (c === "[") {
        this.i++;
        this.ws();
        if (this.text[this.i] === "]") {
          this.i++;
          value = [];
        } else {
          this.stack.push({ kind: "array", value: [] });
          continue;
        }
      } else {
        value = this.scalar();
      }

      // Attach `value`, closing containers as their closing brackets come.
      for (;;) {
        const top = this.stack.at(-1);
        if (top === undefined) {
          result = value;
          break;
        }
        this.ws();
        if (top.kind === "array") {
          top.value.push(value);
          const d = this.text[this.i];
          if (d === ",") {
            this.i++;
            this.ws();
            value = undefined;
            break;
          }
          if (d === "]") {
            this.i++;
            this.stack.pop();
            value = top.value;
            continue;
          }
          this.fail(`expected , or ] in an array, found ${this.describe(this.i)}`);
        } else {
          const key = top.key as string;
          Object.defineProperty(top.value, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
          });
          const d = this.text[this.i];
          if (d === ",") {
            this.i++;
            this.ws();
            top.key = this.readKey(top);
            value = undefined;
            break;
          }
          if (d === "}") {
            this.i++;
            this.stack.pop();
            value = top.value;
            continue;
          }
          this.fail(`expected , or } in an object, found ${this.describe(this.i)}`);
        }
      }
      if (result !== undefined || this.stack.length === 0) break;
    }
    this.ws();
    if (this.i < this.text.length) {
      this.fail(`unexpected ${this.describe(this.i)} after the end of the JSON value`);
    }
    return result as JsonValue;
  }

  /** Reads `"key" :` and checks the key is new in this object. Leaves `i` at the value. */
  private readKey(frame: Frame & { kind: "object" }): string {
    if (this.text[this.i] !== '"') {
      this.fail(`expected a string key in an object, found ${this.describe(this.i)}`);
    }
    const key = this.string();
    if (frame.keys.has(key)) {
      throw new DuplicateFailure(`the key ${JSON.stringify(key)} appears twice`, this.pointer(key));
    }
    frame.keys.add(key);
    this.ws();
    if (this.text[this.i] !== ":") {
      this.fail(`expected : after an object key, found ${this.describe(this.i)}`);
    }
    this.i++;
    this.ws();
    return key;
  }

  private scalar(): JsonValue {
    const t = this.text;
    const c = t[this.i];
    if (c === '"') return this.string();
    if (t.startsWith("true", this.i)) {
      this.i += 4;
      return true;
    }
    if (t.startsWith("false", this.i)) {
      this.i += 5;
      return false;
    }
    if (t.startsWith("null", this.i)) {
      this.i += 4;
      return null;
    }
    if (c === "-" || (c !== undefined && c >= "0" && c <= "9")) {
      NUMBER.lastIndex = this.i;
      const m = NUMBER.exec(t);
      if (m === null) this.fail("a malformed number");
      this.i += m[0].length;
      return Number(m[0]);
    }
    return this.fail(`expected a JSON value, found ${this.describe(this.i)}`);
  }

  private string(): string {
    const t = this.text;
    const start = this.i;
    this.i++; // the opening quote
    let out = "";
    let runStart = this.i;
    for (;;) {
      if (this.i >= t.length) this.fail("a string is not closed", start);
      const code = t.charCodeAt(this.i);
      if (code === 0x22) {
        out += t.slice(runStart, this.i);
        this.i++;
        return out;
      }
      if (code < 0x20) this.fail("a control character inside a string must be escaped");
      if (code !== 0x5c) {
        this.i++;
        continue;
      }
      out += t.slice(runStart, this.i);
      const e = t[this.i + 1];
      switch (e) {
        case '"':
        case "\\":
        case "/":
          out += e;
          this.i += 2;
          break;
        case "b":
          out += "\b";
          this.i += 2;
          break;
        case "f":
          out += "\f";
          this.i += 2;
          break;
        case "n":
          out += "\n";
          this.i += 2;
          break;
        case "r":
          out += "\r";
          this.i += 2;
          break;
        case "t":
          out += "\t";
          this.i += 2;
          break;
        case "u": {
          const hex = t.slice(this.i + 2, this.i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail("a \\u escape needs four hex digits");
          // A lone surrogate is kept as it is, as JSON.parse keeps it.
          out += String.fromCharCode(Number.parseInt(hex, 16));
          this.i += 6;
          break;
        }
        default:
          this.fail(`an unknown escape \\${e ?? ""}`);
      }
      runStart = this.i;
    }
  }
}
