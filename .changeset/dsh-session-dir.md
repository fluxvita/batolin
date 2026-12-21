---
"@fluxvita/batolin": patch
---

An agent session can take in a dsh account for you again (`batolin account add --host dsh`, as the getting-started guide has it). Before, a dsh home was judged by a Claude Code account directory's marks and refused. A session's dsh home now has to look like one: a `profiles/` directory in it, which dsh makes the first time it runs.
