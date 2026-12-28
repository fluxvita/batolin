---
"@fluxvita/batolin": patch
---

Speed up the board canvas when dragging, pointing at, or updating seats: unchanged boards stay as they are without rebuilding their SVG, dragging moves seats and links in place instead of redrawing the whole board each frame, tooltips move on the compositor without forcing layout on each pixel, and heavy SVG drop-shadows and backdrop blurs over the board are replaced with crisp vector borders and opaque paper surfaces.
