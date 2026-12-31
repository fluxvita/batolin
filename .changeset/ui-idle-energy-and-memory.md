---
"@fluxvita/batolin": patch
---

The page takes less of the processor, the graphics and the memory while nothing happens. It does so by replacing container `:has()` selectors with explicit classes, pausing resting animations and occluded redraws, releasing permanent `will-change` and stacked `backdrop-filter` layers, deduplicating HUD badge and minimap updates, and bounding long-lived delivery status caches.
