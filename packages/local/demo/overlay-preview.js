// Demo-only overlay preview events and synthetic helpers (moved out of `src/ui/page/overlay.js`
// so the shipped npm package never fabricates blockers, alerts, or completion results).
// Used strictly with synthetic data in `packages/local/demo/`.

export const OVERLAY_PREVIEW_EVENTS = [
  {
    line: "my-fleet",
    seat: "ios",
    kind: "question",
    detail: "等待在宿主终端确认签名配置",
    bad: false,
  },
  {
    line: "scale-fleet",
    seat: "ops",
    kind: "permission",
    detail: "等待宿主批准命令",
    bad: false,
  },
  {
    line: "team-line",
    seat: "qa",
    kind: "failed",
    detail: "席位异常失败，请清除状态或查看日志",
    bad: true,
  },
];

/**
 * Builds a synthetic blocker event for local demo/animation previews.
 * @param {number} seq
 * @param {"P0" | "P1" | "P2"} [prioOverride]
 */
export function buildPreviewBlocker(seq, prioOverride) {
  const pool =
    prioOverride === "P0"
      ? OVERLAY_PREVIEW_EVENTS.filter((e) => e.bad || e.kind === "permission")
      : prioOverride === "P1"
        ? OVERLAY_PREVIEW_EVENTS.filter((e) => !e.bad)
        : OVERLAY_PREVIEW_EVENTS;
  const src = pool.length > 0 ? pool : OVERLAY_PREVIEW_EVENTS;
  const pick = src[(seq - 1) % src.length] ?? OVERLAY_PREVIEW_EVENTS[0];
  const prio = /** @type {"P0" | "P1" | "P2"} */ (prioOverride ?? (pick.bad ? "P0" : "P1"));
  const isAlert = prio === "P0" || pick.bad || pick.kind === "permission";
  return {
    key: `sim|${seq}|${pick.line}|${pick.seat}`,
    line: pick.line,
    seat: pick.seat,
    kind: prio === "P0" && !isAlert ? "failed" : pick.kind,
    priority: prio,
    detail: pick.detail,
    bad: isAlert,
    simulated: true,
  };
}

/**
 * Builds a synthetic completion banner for local demo/animation previews.
 */
export function buildPreviewDone() {
  return {
    seat: "qa",
    title: "回归套件通过，席位已回到空闲",
  };
}
