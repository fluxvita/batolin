// Comparing batolin versions (4.14 local.stop from a session: only to a higher version). The
// semantic versioning precedence: major.minor.patch numerically, a version with a prerelease
// below the same one without, prerelease identifiers compared one by one (numbers numerically
// and below words). Build metadata (+…) is ignored.

const VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Negative, zero or positive as `a` is below, equal to or above `b`; null if either is not a
 * version.
 */
export function compareVersions(a: unknown, b: unknown): number | null {
  if (typeof a !== "string" || typeof b !== "string") return null;
  const x = VERSION_RE.exec(a);
  const y = VERSION_RE.exec(b);
  if (x === null || y === null) return null;
  for (const i of [1, 2, 3]) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return Math.sign(d);
  }
  const p = x[4];
  const q = y[4];
  if (p === undefined || q === undefined) {
    return p === q ? 0 : p === undefined ? 1 : -1;
  }
  const ps = p.split(".");
  const qs = q.split(".");
  for (let i = 0; i < Math.max(ps.length, qs.length); i++) {
    const s = ps[i];
    const t = qs[i];
    if (s === undefined) return -1;
    if (t === undefined) return 1;
    const sn = /^\d+$/.test(s);
    const tn = /^\d+$/.test(t);
    if (sn && tn) {
      const d = Number(s) - Number(t);
      if (d !== 0) return Math.sign(d);
    } else if (sn !== tn) {
      return sn ? -1 : 1;
    } else if (s !== t) {
      return s < t ? -1 : 1;
    }
  }
  return 0;
}
