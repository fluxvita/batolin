# Changesets

A change a user can notice comes with a changeset in the same pull request: `pnpm changeset`, then pick the packages and the kind of version change, and write one line for the changelog. `@fluxvita/batolin` and `@fluxvita/batolin-protocol` always share one version (a fixed group); `@fluxvita/batolin-cloud` is private and not versioned here.

The changelogs are written from these files by `pnpm release:version` on a release branch, never by hand. See [`RELEASING.md`](../RELEASING.md).
