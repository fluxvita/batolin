// Lightweight keyed DOM reconciliation and frame coalescing for batolin ui.
// Keeps existing nodes in place across live status/log refreshes so input focus, scroll position,
// and expanded disclosures are never reset. Plain DOM node APIs only.

/**
 * Reconciles `container`'s element children against `items` keyed by `keyOf`.
 * Existing nodes with matching keys are updated in place and only repositioned when out of order.
 *
 * @template T
 * @param {Element} container
 * @param {readonly T[]} items
 * @param {(item: T) => string} keyOf
 * @param {(item: T) => Element} create
 * @param {(node: Element, item: T) => void} update
 */
export function keyedList(container, items, keyOf, create, update) {
  /** @type {Map<string, Element>} */
  const existing = new Map();
  for (const child of [...container.children]) {
    const key = child.getAttribute("data-key");
    if (key !== null && !existing.has(key)) existing.set(key, child);
    else child.remove();
  }

  /** @type {Set<string>} */
  const kept = new Set();
  /** @type {Element[]} */
  const ordered = [];
  for (const item of items) {
    const key = keyOf(item);
    if (kept.has(key)) continue;
    kept.add(key);
    let node = existing.get(key);
    if (node === undefined) {
      node = create(item);
      node.setAttribute("data-key", key);
    }
    update(node, item);
    ordered.push(node);
  }

  for (const [key, node] of existing) {
    if (!kept.has(key)) node.remove();
  }

  // Place nodes from the end backwards so already-ordered runs stay untouched in the DOM.
  /** @type {Element | null} */
  let next = null;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const node = /** @type {Element} */ (ordered[i]);
    if (node.parentNode !== container || node.nextElementSibling !== next) {
      container.insertBefore(node, next);
    }
    next = node;
  }
}

/**
 * Coalesces bursts of render requests into one callback per animation frame.
 *
 * @param {() => void} fn
 * @param {(cb: () => void) => unknown} [schedule]
 */
export function coalesceRender(fn, schedule) {
  let pending = false;
  const run =
    schedule ??
    ((cb) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(cb);
      else setTimeout(cb, 16);
    });
  return () => {
    if (pending) return;
    pending = true;
    run(() => {
      pending = false;
      fn();
    });
  };
}
