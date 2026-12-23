---
"@fluxvita/batolin": patch
---

A variable that chooses an account (`CLAUDE_CONFIG_DIR`, `DSH_HOME`) with an empty value counts as not set, in a seat's `env` and `env_pass` and in `adapters.<host>`: it is not handed to the host, which then uses its own directory. A session that adds a seat without naming an account is refused when the host's own account has not been taken in.
