# Releasing

How batolin is versioned and published ([decision record 0017](docs/zh-CN/process/decisions/0017-npm-packages.md); the process follows saveslot's). Rules only: the commands are the release workflow (`.github/workflows/release.yml`) and the scripts it calls.

## What is published

`npm install --global @fluxvita/batolin` installs batolin. Two packages are published to npm under the `@fluxvita` scope, one [Changesets](https://github.com/changesets/changesets) fixed group (`.changeset/config.json`), always at the same version:

| Package | Published | Why |
| --- | --- | --- |
| `@fluxvita/batolin` | Yes | The `batolin` command: the command line, the local process, the built-in adapters and the LAN hub ([decision record 0028](docs/zh-CN/process/decisions/0028-lan-hub-in-the-batolin-package.md)). The only package whose interface is promised. |
| `@fluxvita/batolin-protocol` | Yes | The pure protocol modules, which `@fluxvita/batolin` depends on and an adapter or client of its own may use. Its interface may change in any release before 1.0. |
| `@fluxvita/batolin-cloud` | No | The public deployment (web pages, sign-in, passkeys) around the hub core that `@fluxvita/batolin` carries. Not usable yet; private and not versioned. |

Each package ships its build (`dist`; the build's tsconfig makes no source maps), `README.md`, `LICENSE` and `NOTICE` (copies of the root's), and no sources or tests. Neither has a runtime dependency but the other, nor any install or publish script; the hub's sources (`packages/local/src/hub/`) import nothing but Node.js, their own package and protocol. protocol's published `exports` map the module names the build imports (`@fluxvita/batolin-protocol/subjects.ts`) to its compiled JavaScript (`publishConfig.exports`); in the repository they stay the sources. Dependencies between the two are `workspace:*` in the repository and the exact version when published. `pnpm check` checks all of this (`scripts/release-check.ts`).

## Versions

- Before 1.0 the version is 0.x.
- Every change a user can notice comes with a changeset (`pnpm changeset`) in the same pull request. The changelogs (`packages/*/CHANGELOG.md`) are written by `changeset version` from them, never by hand.
- `pnpm release:version` runs `changeset version` and makes `VERSION` (`packages/local/src/version.ts`) follow, with `RELEASE_BEFORE` there the version it was, and for a release (not a prerelease) the links to the getting-started guide in `README.md` and `README.zh-CN.md`. They point at the guide of the released version, by its tag: the guide on `main` already tells of what the next version will have.
- A changeset's bump is what the next release from `main` will be. While that release is a patch of the line a release branch is on (0.2.1 after 0.2.0, say), every changeset on `main` is a patch: a minor there would make 0.3.0. A minor goes in only once the next release is a new minor version, which its page says: `docs/releases/0.<minor>.0.md` (or a prerelease's), a draft at first, goes into `main` before the first such changeset or with it. Without it `pnpm check` refuses a minor, on every branch (`scripts/release-check.ts`).
- A release's git tags are on the commit that was published, a commit of the release branch: one per package (`@fluxvita/batolin@<version>`, `@fluxvita/batolin-protocol@<version>`), and `v<version>` for the whole release.

## Branches

- `main` is the development line of the next version. Every pull request targets `main`.
- `release/0.<minor>` is the release branch of a minor version, made from `main` when that version enters the last stretch before its release. From then on it takes only fixes and the documentation and CI changes the release needs.
- `main` first, then the release branch: a change that has to be in a release branch is merged into `main` as usual, and a maintainer cherry-picks that squash commit onto the release branch (`git cherry-pick -x`). No pull request targets a release branch. When `main` holds nothing beyond what the release is to have, a maintainer may instead make the release branch's tree `main`'s, in one commit that names the commit of `main` it is (`chore(release): release/0.<minor> takes main as it is for <version>`, as for 0.2.2): after it, `git diff <that commit> HEAD` on the release branch is empty. Then the version commit, as always.
- A release branch takes fixes only, and so its changesets are patches, save the minor that starts its line (the first release of `release/0.<minor>`). `pnpm release:version` refuses any other, writing nothing, and `check` on a push to a release branch reports it (`scripts/release-check.ts`).
- The cherry-pick keeps the changeset as it is, its file name included. The release's version commit uses it up (moves it into `.changeset/pre/` in pre mode, deletes it otherwise), and that commit brought back to `main` (step 6) does the same there. A changeset renamed or rewritten on one side would be counted a second time by the next release from `main`.
- Release branches are protected by a ruleset on `release/**` (or classic branch protection) that **restricts creating them** ("Restrict creations"; classically "Restrict pushes that create matching branches"), and pushing to them, to maintainers; force pushes are refused, and they are not deleted. The release workflow runs on `main` whatever branch it publishes (see "Credentials"), so this rule is what keeps anyone else from making a branch whose version it would publish.
- Only the newest release branch releases, patch versions included: a version older than one on npm, a prerelease of a newer version included, would move `latest`, `next` and the latest GitHub Release back. The release workflow refuses it (`scripts/release-due.ts`): a fix for an older minor version is not published to npm. It also refuses a version that is not of the branch's line (`release/0.2` releases `0.2.x` only), and fails, rather than publish, when npm cannot be asked what it has.

## A release

1. Before the version commit, the release manager writes `docs/releases/<version>.md` (on `main`, brought to the release branch like any other change): a short introduction (what the release is, for whom), then a section `## Upgrading from <the previous version>` saying what someone upgrading does (when nothing, it says so), then any further section. It is required: without it nothing is published (step 4). The release page's other parts are made from the changesets ("The Release page" below).
2. On the release branch, `pnpm exec changeset status --verbose` must compute the next version from the last one released; if it starts from an older one, the previous release was not brought back to `main` (step 6), and that is done first. Then a maintainer adds the commit `chore(release): <version>`, made by `pnpm release:version` (before the first release of a minor version, after `pnpm exec changeset pre exit`).
3. On that push, `check` runs on the release branch. The release workflow runs only once it has passed, and on the commit it checked.
4. The release workflow first decides (`scripts/release-due.ts`): it refuses a branch not named `release/0.<minor>` and a version older than one released; it publishes nothing in pre mode, at version 0.0.0 (a release branch before its version commit), or when both packages have the version on npm already. Otherwise it checks that `docs/releases/<version>.md` is there and whole (`node scripts/release-notes.ts --check <version>`), builds, runs `pnpm release:check` and `pnpm smoke:install` (the packages packed, their contents checked, installed with `npm install --global --offline` into a prefix of their own and taken through the getting started steps), and publishes what is not on npm yet with `changeset publish`, as `latest`, with provenance, through npm trusted publishing. Then it makes the missing tags (`@fluxvita/batolin@<version>`, `@fluxvita/batolin-protocol@<version>` and `v<version>`, annotated, on the commit published), pushes them by name and reads them back from GitHub, failing if one is not there, points `next` at the release for both packages, and creates the GitHub Release with the page `scripts/release-notes.ts` makes.
   - A run that published one package and failed on the other leaves a release npm cannot install. Running the workflow again (by hand, on the release branch) publishes the other, and makes the tags and the Release it did not make.
   - A run that published both packages and then failed (pushing the tags, moving `next`, creating the Release) is done as far as the workflow is concerned: run again, it finds both versions on npm and does nothing. What it did not do, the maintainer does by hand (step 5).
   - A run by hand publishes only a commit whose `check` passed on a push; the workflow asks GitHub for it.
5. The maintainer checks: `git ls-remote --tags origin` lists all three tags, `v<version>`, `@fluxvita/batolin@<version>` and `@fluxvita/batolin-protocol@<version>`, each on the release commit; `npm dist-tag ls` for each package shows `latest` and `next` on the version; in an empty directory, `npm install --global --prefix <a temporary directory> @fluxvita/batolin@<version>` and its `batolin help` and `batolin guide` work; the Release is there. What the workflow did not do, the maintainer does by hand.
6. The maintainer brings the release commit (the versions, the changelogs and the changesets it used up) to `main` in a pull request (`git cherry-pick -x`), so that the next version starts from the released one. A release is not finished until it is merged. Every version commit is brought back, each prerelease's included, before the next version commit is made: otherwise `main`'s versions and changelogs differ from the release branch's, the next one does not apply cleanly, and changesets already released stay on `main` to be counted again.

Nothing is published from a laptop, except a prerelease and a package's first version (see "Credentials").

## The Release page

`node scripts/release-notes.ts <version>` makes it, in this order:

1. the introduction from `docs/releases/<version>.md`, then the install command (`npm install --global @fluxvita/batolin`, from `@next` for a prerelease, then `btl start`);
2. `## Upgrading from …` and any further section, from the same file;
3. `## What's new`: the first sentence of each changeset of the version, one line each, without commit hashes;
4. `## Groundwork for later versions`, when there is any: the same for the changesets starting with `Groundwork:`;
5. every changeset's full text, folded away (`<details>`).

The changesets are the version's entries of both published packages' changelogs, each once, without the lines the fixed group adds by itself. How to write one so that its first sentence reads well there: [`.changeset/README.md`](.changeset/README.md). Without `docs/releases/<version>.md` (or without its introduction, or its "Upgrading from" section) the script exits 1 and says what is missing; `--check` only checks. Required from 0.1.0-rc.3 on; the pages of 0.1.0-rc.0 to rc.2 were written by hand.

## Prereleases

- A prerelease is `<version>-rc.<n>` (Changesets pre mode, `pnpm exec changeset pre enter rc`), published with the dist-tag `next`. Like a release, it is made from the release branch and tagged there.
- A package's very first version on npm may get `latest` as well, whatever dist-tag it is published with. After the first prerelease, read the dist-tags back; if `latest` points at the prerelease too, say so on its Release page, until the first release moves it.
- While `.changeset/pre.json` exists the release workflow publishes nothing.
- In pre mode the changesets a prerelease used are moved into `.changeset/pre/`; only those left in `.changeset/` are counted for the next prerelease. The release after `pnpm exec changeset pre exit` uses them all and deletes `.changeset/pre/` and `pre.json`; brought back to `main`, that leaves pre mode on `main` too, and the changesets waiting there are counted from the released version.
- A maintainer publishes it from their own machine, in an interactive terminal (npm asks for two-factor authentication), from the version commit whose `check` passed: `node scripts/release-notes.ts --check <version> && pnpm install --frozen-lockfile && pnpm build && pnpm smoke:install && pnpm -r publish --tag next --no-git-checks`. Not `changeset publish`: in pre mode it refuses `--tag`, and without it the prerelease would be put on `rc`. A run cut short can be run again; versions already published are skipped.
- Afterwards the maintainer runs `pnpm changeset tag`, tags `v<version>`, checks with `git tag -l` that all three tags are there (`changeset tag` says it made a tag even when `git tag` failed, for example with no git identity), pushes the tags, creates the GitHub prerelease with the page `node scripts/release-notes.ts <version>` makes, and checks every package's `next` and `latest` (`npm dist-tag ls`). A prerelease published by hand carries no provenance.
- `pnpm smoke:install` touches nothing outside its temporary directory: its environment is built from nothing (`HOME`, the data directory, npm's prefix, cache and both configuration files are in it). If its `local stop` is refused (a command run inside a Claude Code session may not count as an operator, specification 4.2), it ends the local process it started by its pid; any process of its own left at the end is ended, and the run fails.

## Credentials

- The release workflow's checkout keeps no token: the job's GitHub token (`contents: write`) is given to the one step that pushes the tags, not to install, build, the smoke test or publishing.
- The release workflow publishes with npm trusted publishing: each published package trusts the GitHub Actions workflow `release.yml` of `fluxvita/batolin`, in the environment `npm`, with "Allow npm publish" and "Allow npm dist-tag" on. pnpm (12.12.1 or later) trades the job's OIDC token (`id-token: write`) for a short-lived npm token. The repository stores no npm token, and the workflow configures none.
- The publish job runs in the GitHub environment `npm`, whose deployment branches are `main` and `release/**`: a `workflow_run` run is on `main`, a retry by hand on a release branch. A copy of the workflow changed on another branch gets no token npm accepts. But a `workflow_run` run is on `main` whatever branch it publishes, so the environment's rule always passes for it: what guards publishing is who may create and push release branches (the ruleset in "Branches"), and the workflow's own check of the branch's name. The environment has no required reviewers: a release is a version commit a maintainer pushes to a protected branch, after `check` has passed on it.
- npm sets up a trusted publisher only for a package that is on npm already, so each package's first version (the first prerelease) is published by an owner of the scope by hand, with two-factor authentication, as a prerelease above; the trusted publisher is set up right after. One that has not published within 2 days of being created expires, so it is set up shortly before the release that first uses it.
- Once the workflow has published through OIDC, each package's publishing access is "Require two-factor authentication and disallow tokens".
- These settings on npm and GitHub are made by their owners when the repository moves to GitHub; they are not part of the repository.
