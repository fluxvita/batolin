---
"@fluxvita/batolin": patch
---

A seat follows its session's new name in two more cases: a session an operator gave the seat to (`batolin seat rebind`), and one that registered itself with `batolin seat register`, are moved when the session is renamed to another seat's name, `<line>:<seat>`. One that registered itself moves only to a name it could have registered. A seat registered with an older batolin command line does not follow. `batolin seat rebind` makes a seat that was never registered with `--create`, or when you say yes in a terminal. `batolin doctor` no longer warns about a session whose name is not a seat's.
