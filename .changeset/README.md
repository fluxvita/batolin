# Changesets

A change a user can notice comes with a changeset in the same pull request: `pnpm changeset`, then pick the packages and the kind of version change, and write the text for the changelog. `@fluxvita/batolin` and `@fluxvita/batolin-protocol` always share one version (a fixed group); `@fluxvita/batolin-cloud` is private and not versioned here.

The changelogs are written from these files by `pnpm release:version` on a release branch, never by hand. See [`RELEASING.md`](../RELEASING.md).

## Writing one

The GitHub Release page (`scripts/release-notes.ts`) lists each changeset by its **first sentence** under "What's new", and its full text further down, folded away. So:

- The first sentence is a short summary a user understands: what they can do now, or what changed for them. For example: "`batolin ui` shows what batolin is doing in a browser." It ends with a period, and does not start with a commit, a package's name, or a protocol's or the code's names for things.
- Details follow, in the same text: commands, flags, protocol requests, edge cases.
- A change a user of the current version cannot notice (groundwork for a later version, such as the cloud, which is not published) starts with `Groundwork:`: "Groundwork: the cloud keeps each line's collaborators." It is listed under "Groundwork for later versions".
- Changesets name `@fluxvita/batolin` (or `@fluxvita/batolin-protocol`), also for groundwork: one that names only `@fluxvita/batolin-cloud` is never used up by `changeset version`, and one naming both is refused.

