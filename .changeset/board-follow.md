---
"@fluxvita/batolin": patch
---

`batolin ui`'s page may follow `board.follow`: one stream for the board, the decision inbox and the seat details, over the lines it chooses or `"all"`. Each line is followed once by the whole `batolin ui`, at most 64 lines, however many tabs follow it. A name's values are merged within 250 ms. The page changes its lines with an `update` frame instead of opening the stream again. The decision inbox's proposals and joins (on a LAN hub) are pushed whenever they change. `local.status` gives `paused_accounts`, empty until accounts are paused (4.16).
