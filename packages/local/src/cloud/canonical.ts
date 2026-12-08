// A canonical JSON text of a value: object keys sorted, no whitespace. Two documents that differ
// only in layout and key order give the same text (the comparison 4.14 rules.push asks for: the
// rules the cloud has now against the ones last submitted). The rules hold only strings, whole
// numbers, booleans, null, arrays and objects, for which this is what RFC 8785 gives too.

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
