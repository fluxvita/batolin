---
"@fluxvita/batolin": patch
---

Fixes three small UI glitches on the canvas and overview: empty-line CTA clicks are no longer swallowed by canvas drag/marquee capture, centered command-pill presses keep their horizontal alignment (`scale` instead of clobbering `translateX(-50%)`), unknown hosts render the neutral server icon instead of Claude's, and overview resource spine labels follow dragged cards.
