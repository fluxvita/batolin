// DNS messages as mDNS carries them (RFC 1035 4, RFC 6762), for one service type only
// (`_batolin._tcp.local`, 5.11 "发现"): written plainly (no compression), and read as untrusted
// input. A packet from the network is anyone's: it is read within fixed limits (its size, how
// many records, how long a name, how many compression pointers, each pointing back), and anything
// that does not fit them, or is malformed, makes the whole packet dropped (null), never thrown on
// past this file. Only the record types a hub's advertisement uses are kept (PTR, SRV, TXT, A,
// AAAA); others are skipped by their length.

/** The service type a hub advertises. */
export const SERVICE = "_batolin._tcp.local";

/** The mDNS group and port (RFC 6762). */
export const MDNS_PORT = 5353;
export const MDNS_V4 = "224.0.0.251";
export const MDNS_V6 = "ff02::fb";

/** The largest packet read (RFC 6762 17: 9000 bytes); larger ones are dropped. */
export const MAX_PACKET = 9000;
/** The most records of each section read; a packet with more is dropped. */
const MAX_RECORDS = 64;
/** The most compression pointers followed in one name. */
const MAX_POINTERS = 32;
/** A name's longest (RFC 1035: 255 octets, 63 per label). */
const MAX_NAME = 255;
const MAX_LABEL = 63;

export const TYPE = { A: 1, PTR: 12, TXT: 16, AAAA: 28, SRV: 33, ANY: 255 } as const;
const CLASS_IN = 1;
/** The top bit of a record's class: cache-flush (answers) or unicast-response (questions). */
const CLASS_TOP = 0x8000;

export interface Question {
  name: string;
  type: number;
  /** RFC 6762 5.4: the asker wants a unicast answer. */
  unicast: boolean;
}

export type RecordData =
  | { type: typeof TYPE.PTR; target: string }
  | { type: typeof TYPE.SRV; priority: number; weight: number; port: number; target: string }
  | { type: typeof TYPE.TXT; strings: string[] }
  | { type: typeof TYPE.A; address: string }
  | { type: typeof TYPE.AAAA; address: string };

export type DnsRecord = RecordData & {
  name: string;
  ttl: number;
  /** RFC 6762 10.2: this record replaces what is cached for its name and type. */
  flush: boolean;
};

export interface Message {
  id: number;
  response: boolean;
  questions: Question[];
  answers: DnsRecord[];
  /** The authority and additional sections, read together. */
  additional: DnsRecord[];
}

class Malformed extends Error {}

function fail(why: string): never {
  throw new Malformed(why);
}

// ---- writing ----

function nameBytes(name: string): Buffer {
  const parts: Buffer[] = [];
  for (const label of name.split(".")) {
    const b = Buffer.from(label, "utf8");
    if (b.length === 0 || b.length > MAX_LABEL) throw new RangeError(`a label of ${name}`);
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(Buffer.from([0]));
  const out = Buffer.concat(parts);
  if (out.length > MAX_NAME) throw new RangeError(`${name} is too long`);
  return out;
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function ipv4Bytes(address: string): Buffer {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || !parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255)) {
    throw new RangeError(`not an IPv4 address: ${address}`);
  }
  return Buffer.from(parts);
}

function ipv6Bytes(address: string): Buffer {
  const [head, tail] = address.includes("::") ? address.split("::") : [address, undefined];
  const groups = (s: string | undefined) => (s === undefined || s === "" ? [] : s.split(":"));
  const h = groups(head);
  const t = groups(tail);
  const fill = tail === undefined ? 0 : 8 - h.length - t.length;
  const all = [...h, ...Array<string>(Math.max(fill, 0)).fill("0"), ...t];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) {
    throw new RangeError(`not an IPv6 address: ${address}`);
  }
  return Buffer.concat(all.map((g) => u16(Number.parseInt(g, 16))));
}

function rdata(r: RecordData): Buffer {
  switch (r.type) {
    case TYPE.PTR:
      return nameBytes(r.target);
    case TYPE.SRV:
      return Buffer.concat([u16(r.priority), u16(r.weight), u16(r.port), nameBytes(r.target)]);
    case TYPE.TXT:
      return Buffer.concat(
        r.strings.map((s) => {
          const b = Buffer.from(s, "utf8");
          if (b.length > 255) throw new RangeError("a TXT string is longer than 255 bytes");
          return Buffer.concat([Buffer.from([b.length]), b]);
        }),
      );
    case TYPE.A:
      return ipv4Bytes(r.address);
    case TYPE.AAAA:
      return ipv6Bytes(r.address);
  }
}

/** `m` as a DNS message (names written out in full). */
export function encode(m: Message): Buffer {
  const header = Buffer.concat([
    u16(m.id),
    // QR, and AA on a response (RFC 6762 18.4).
    u16(m.response ? 0x8400 : 0),
    u16(m.questions.length),
    u16(m.answers.length),
    u16(0),
    u16(m.additional.length),
  ]);
  const questions = m.questions.map((q) =>
    Buffer.concat([nameBytes(q.name), u16(q.type), u16(CLASS_IN | (q.unicast ? CLASS_TOP : 0))]),
  );
  const records = [...m.answers, ...m.additional].map((r) => {
    const data = rdata(r);
    return Buffer.concat([
      nameBytes(r.name),
      u16(r.type),
      u16(CLASS_IN | (r.flush ? CLASS_TOP : 0)),
      u32(r.ttl),
      u16(data.length),
      data,
    ]);
  });
  return Buffer.concat([header, ...questions, ...records]);
}

// ---- reading ----

/** The name at `at` (with pointers, each back to an earlier offset); its end in the buffer. */
function readName(buf: Buffer, at: number): { name: string; next: number } {
  const labels: string[] = [];
  let pos = at;
  let next = -1;
  let pointers = 0;
  let length = 0;
  for (;;) {
    if (pos >= buf.length) fail("a name runs past the packet");
    const len = buf[pos] as number;
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) fail("a pointer runs past the packet");
      const to = ((len & 0x3f) << 8) | (buf[pos + 1] as number);
      // Only back, and a bounded number of times: no loops, no long chains.
      if (to >= pos || ++pointers > MAX_POINTERS) fail("a pointer that does not point back");
      if (next < 0) next = pos + 2;
      pos = to;
      continue;
    }
    if ((len & 0xc0) !== 0) fail("a label type not known");
    if (len === 0) {
      if (next < 0) next = pos + 1;
      break;
    }
    if (pos + 1 + len > buf.length) fail("a label runs past the packet");
    length += len + 1;
    if (length > MAX_NAME) fail("a name too long");
    labels.push(buf.toString("utf8", pos + 1, pos + 1 + len));
    pos += 1 + len;
  }
  return { name: labels.join("."), next };
}

function need(buf: Buffer, at: number, n: number): void {
  if (at + n > buf.length) fail("a field runs past the packet");
}

function readRecord(buf: Buffer, at: number): { record: DnsRecord | null; next: number } {
  const { name, next: afterName } = readName(buf, at);
  need(buf, afterName, 10);
  const type = buf.readUInt16BE(afterName);
  const cls = buf.readUInt16BE(afterName + 2);
  const ttl = buf.readUInt32BE(afterName + 4);
  const len = buf.readUInt16BE(afterName + 8);
  const start = afterName + 10;
  need(buf, start, len);
  const end = start + len;
  const next = end;
  if ((cls & ~CLASS_TOP) !== CLASS_IN) return { record: null, next };
  const base = { name, ttl, flush: (cls & CLASS_TOP) !== 0 };
  const inRdata = (n: { next: number }) => {
    if (n.next > end) fail("a name runs past its record");
  };
  switch (type) {
    case TYPE.PTR: {
      const t = readName(buf, start);
      inRdata(t);
      return { record: { ...base, type: TYPE.PTR, target: t.name }, next };
    }
    case TYPE.SRV: {
      if (len < 7) fail("an SRV record too short");
      const t = readName(buf, start + 6);
      inRdata(t);
      return {
        record: {
          ...base,
          type: TYPE.SRV,
          priority: buf.readUInt16BE(start),
          weight: buf.readUInt16BE(start + 2),
          port: buf.readUInt16BE(start + 4),
          target: t.name,
        },
        next,
      };
    }
    case TYPE.TXT: {
      const strings: string[] = [];
      let p = start;
      while (p < end) {
        const n = buf[p] as number;
        if (p + 1 + n > end) fail("a TXT string runs past its record");
        strings.push(buf.toString("utf8", p + 1, p + 1 + n));
        p += 1 + n;
      }
      return { record: { ...base, type: TYPE.TXT, strings }, next };
    }
    case TYPE.A: {
      if (len !== 4) fail("an A record not 4 bytes");
      const address = [...buf.subarray(start, end)].join(".");
      return { record: { ...base, type: TYPE.A, address }, next };
    }
    case TYPE.AAAA: {
      if (len !== 16) fail("an AAAA record not 16 bytes");
      const groups: string[] = [];
      for (let i = 0; i < 8; i++) groups.push(buf.readUInt16BE(start + i * 2).toString(16));
      return { record: { ...base, type: TYPE.AAAA, address: groups.join(":") }, next };
    }
    default:
      // Another type: skipped by its length.
      return { record: null, next };
  }
}

/** `buf` read as a DNS message within the limits above; null when it does not fit them. */
export function decode(buf: Buffer): Message | null {
  try {
    if (buf.length < 12 || buf.length > MAX_PACKET) return null;
    const counts = [4, 6, 8, 10].map((o) => buf.readUInt16BE(o));
    if (counts.some((c) => c > MAX_RECORDS)) return null;
    const [qd, an, ns, ar] = counts as [number, number, number, number];
    let pos = 12;
    const questions: Question[] = [];
    for (let i = 0; i < qd; i++) {
      const { name, next } = readName(buf, pos);
      need(buf, next, 4);
      const type = buf.readUInt16BE(next);
      const cls = buf.readUInt16BE(next + 2);
      pos = next + 4;
      if ((cls & ~CLASS_TOP) === CLASS_IN) {
        questions.push({ name, type, unicast: (cls & CLASS_TOP) !== 0 });
      }
    }
    const read = (n: number): DnsRecord[] => {
      const out: DnsRecord[] = [];
      for (let i = 0; i < n; i++) {
        const { record, next } = readRecord(buf, pos);
        pos = next;
        if (record !== null) out.push(record);
      }
      return out;
    };
    const answers = read(an);
    const additional = [...read(ns), ...read(ar)];
    const flags = buf.readUInt16BE(2);
    return {
      id: buf.readUInt16BE(0),
      response: (flags & 0x8000) !== 0,
      questions,
      answers,
      additional,
    };
  } catch (err) {
    if (err instanceof Malformed) return null;
    // Anything else read past here is a malformed packet too, never a crash.
    if (err instanceof RangeError) return null;
    throw err;
  }
}

/** DNS names compare without case (RFC 1035 2.3.3). */
export function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
