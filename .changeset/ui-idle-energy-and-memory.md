---
"@fluxvita/batolin": patch
---

Reduce idle CPU, GPU compositing, and memory churn on the web page by replacing container `:has()` selectors with explicit classes, pausing resting animations and occluded redraws, releasing permanent `will-change` and stacked `backdrop-filter` layers, deduplicating HUD badge and minimap updates, and bounding long-lived delivery status caches.
