# Contributing

batolin is in its design stage: the repository holds a draft specification and no code yet. This page lists the conventions that already apply; it will grow with the code.

## Workflow

1. Create a branch from `main`.
2. Open a merge request (a pull request, once the project is on GitHub) against `main`. Say what changes and why, what is left out on purpose, and what was actually run.
3. Once the branch is pushed, add commits at its end, so that what was reviewed stays as it was.
4. A maintainer other than the author approves and squash-merges it. Do not push to `main`.

## Conventions

- **Language.** Commit messages, merge request titles and descriptions, code comments, identifiers, log and error messages are written in English. The specification is written in Chinese under `docs/zh-CN/`; an English edition will be added at the same paths under `docs/` once the specification settles.
- **Commit messages** follow [Conventional Commits](https://www.conventionalcommits.org/): `feat(local): …`, `fix(cli): …`, `docs(spec): …`.
- **Sign off every commit** (`git commit -s`). This is the [Developer Certificate of Origin](https://developercertificate.org/) (DCO): it certifies that you have the right to submit the change under the project license. There is no CLA.
- **AI-assisted contributions.** You may use AI tools. The sign-off is always made by a person, never by a tool, and that person is responsible for the change as if they had written it. Do not add trailers that attribute a commit to an AI tool.
- **Spec first.** A change in behavior updates the specification in the same merge request. An incompatible change to the message envelope, the local protocol or the rules format starts with a decision record under `docs/zh-CN/process/decisions/`.
- **Research ownership.** Technical research and probe records belong in `docs/zh-CN/research/`. Competitor analysis, market and product snapshots, product positioning, pricing and commercial strategy do not belong in this repository.
- **Never commit** secrets, internal addresses, or personal information unrelated to the project. Examples and test data are fictional.

## Development

Requires Node.js 24 or later and pnpm (the version is pinned in `package.json`).

```sh
pnpm install
pnpm check      # typecheck, lint, tests; the same checks the merge request pipeline runs
```

The choice of language, layout and tools is recorded in [`docs/zh-CN/process/decisions/0002-implementation-baseline.md`](docs/zh-CN/process/decisions/0002-implementation-baseline.md).

## Where to talk

- Bugs, tasks and research: issues.
- Security issues: see [`SECURITY.md`](SECURITY.md). Do not open a public issue.

## License

Contributions are licensed under [Apache-2.0](LICENSE).
