---
"@fluxvita/batolin": patch
---

The all-lines overview in `batolin ui` now renders each line as a draggable, soft-body Power-Voronoi pebble island with luminous Morandi washes and draggable shared device and quota cards. Islands scale by seat count, deform smoothly around neighbors with quadratic fillets and a 10px channel gap, sort seat markers by urgency with distinct shapes per state (`×` failed, `!` blocked, filled working, hollow idle) plus `+N` overflow and split `failed · blocked` badges, omit progress arcs when no tasks exist, keep `near`/`at` shared quota tethers visible at rest, honor `prefers-reduced-motion`, keep dragged islands where dropped without springing back to center, bound non-drag physics within 3s and pause when hidden, and dock hover detail cards away from neighboring cards and active tethers.
