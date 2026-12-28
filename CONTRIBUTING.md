# Contributing

batolin's first milestone (M1) works on one computer and is installed from a checkout: see [Getting started](docs/getting-started.md). The specification is still a draft. This page lists the conventions for contributing.

The repository lives at [github.com/fluxvita/batolin](https://github.com/fluxvita/batolin). Issues and pull requests are taken there only; the GitLab repository is a mirror.

## Workflow

1. Create a branch from `main`.
2. Open a pull request against `main`. Say what changes and why, what is left out on purpose, and what was actually run.
3. Once the branch is pushed, add commits at its end, so that what was reviewed stays as it was.
4. A maintainer other than the author approves and squash-merges it ([`MAINTAINERS.md`](MAINTAINERS.md)). Do not push to `main`.

## Conventions

- **Language.** Commit messages, pull request titles and descriptions, code comments, identifiers, log and error messages are written in English. What a person reads in the terminal has its Chinese beside it (`packages/local/src/cli/words/`): a change to the English there looks at the Chinese in the same pull request. The specification is written in Chinese under `docs/zh-CN/`; an English edition will be added at the same paths under `docs/` once the specification settles. The getting-started guide has an English edition (`docs/getting-started.md`) and a Chinese one (`docs/zh-CN/getting-started.md`), section for section: a change to one changes the other in the same pull request.
- **Commit messages** follow [Conventional Commits](https://www.conventionalcommits.org/): `feat(local): …`, `fix(cli): …`, `docs(spec): …`.
- **Sign off every commit** (`git commit -s`). This is the [Developer Certificate of Origin](https://developercertificate.org/) (DCO): it certifies that you have the right to submit the change under the project license. There is no CLA.
- **AI-assisted contributions.** You may use AI tools. The sign-off is always made by a person, never by a tool, and that person is responsible for the change as if they had written it. Do not add trailers that attribute a commit to an AI tool.
- **Changesets.** A change a user can notice comes with a changeset in the same pull request (`pnpm changeset`; [`.changeset/README.md`](.changeset/README.md)). Its first sentence is a short summary a user understands, on one line of the Release page's "What's new": what they can now do or what changed for them, not how. Details follow in the same text. It does not start with a commit, a package's name or the code's names for things. A change with nothing a user of the current version can notice (groundwork for a later version, such as the cloud, which is not published) starts with `Groundwork:`; it goes under its own heading.
- **Spec first.** A change in behavior updates the specification in the same pull request. An incompatible change to the message envelope, the local protocol or the rules format starts with a decision record under `docs/zh-CN/process/decisions/`.
- **Research ownership.** Technical research and probe records belong in `docs/zh-CN/research/`. Competitor analysis, market and product snapshots, product positioning, pricing and commercial strategy do not belong in this repository.
- **Never commit** secrets, internal addresses, or personal information unrelated to the project. Examples and test data are fictional.

## Development

Requires Node.js 24 or later and pnpm (the version is pinned in `package.json`).

```sh
pnpm install
pnpm check      # typecheck, lint, tests; the same checks GitHub Actions runs on a pull request
```

**What tests may reach.** Every test process loads `scripts/test-guard.ts`, and so does every node process it starts. A write outside the temporary directory and this checkout throws and fails the test file, even when the code under test takes the error. The environment of a process that no test started cannot be read, and a host's program installed on your computer (`claude`, `dsh`, `agy`, `codex`) does not start: put a stand-in on `PATH`. Run tests with `pnpm test`, or with the same `--import ../../scripts/test-stdout.ts`; without it nothing of this holds. It is a guardrail: programs other than node, and SQLite, are not covered.

**Tests on a real machine.** A test that runs a batolin of its own against a host's real data must not claim the user's sessions. Claude Code tests use a temporary `HOME` and `CLAUDE_CONFIG_DIR`, so the user's sessions are invisible to them. Antigravity's login works only with the real `HOME`, so its tests can see the user's real conversations: set `adapters.<host>.claim` to `"launched"` in the test's `config.json`, and batolin takes over only the instances it started and claims nothing by session name or title.

The choice of language, layout and tools is recorded in [`docs/zh-CN/process/decisions/0002-implementation-baseline.md`](docs/zh-CN/process/decisions/0002-implementation-baseline.md).

## Where to talk

- Bugs, tasks and research: [issues on GitHub](https://github.com/fluxvita/batolin/issues).
- Questions and discussion: [issues](https://github.com/fluxvita/batolin/issues) or [discussions](https://github.com/fluxvita/batolin/discussions) on GitHub.
- Anything private, such as a Code of Conduct report: [opensource@fluxvita.com](mailto:opensource@fluxvita.com).
- Security issues: see [`SECURITY.md`](SECURITY.md). Do not open a public issue.

## License

Contributions are licensed under [Apache-2.0](LICENSE).
