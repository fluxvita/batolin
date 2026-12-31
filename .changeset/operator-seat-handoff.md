---
"@fluxvita/batolin": patch
---

Add operator-only `seat.brief` and `seat.handoff` local RPCs for deterministic, zero-LLM-token session handoff briefs and race-free rollover (`rebind` and `fresh_start`), with mandatory `expect_instance` CAS, page allowlist protection for hub/admin seats, and untrusted-data sanitization.
