---
"@fluxvita/batolin": patch
---

The `PATH` of a dsh seat in `workspace-write` (dsh's own when a seat names no permission mode) no longer holds directories its session can write: its working directory, the temporary directories, and what a relative or empty entry stands for. Seats in `read-only` and `danger-full-access` get theirs as before.

- A project's own tools (`node_modules/.bin`) are not on that `PATH` any more: the session runs them by their path, or with `pnpm exec` or `npx`. For a seat whose working directory is your home directory, the same goes for everything installed below it, and batolin's own data directory is there too: such a seat may not find batolin, so it gets messages and cannot answer them. `batolin doctor` warns of it; give the seat another working directory.
- `batolin doctor` lists what was left out, and it is in the run log.
- The adapters that come with batolin do not get relative or empty entries of `PATH` either.
