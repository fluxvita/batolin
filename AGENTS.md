# AGENTS.md

Instructions for coding agents working in this repository. The human-facing version is [`CONTRIBUTING.md`](CONTRIBUTING.md).

## What the project is

batolin provides message channels and resource scheduling for agent sessions: sessions and external events exchange messages by name and by subject, and sessions running on different machines become resources that a scheduler can start, stop, watch and wake. Its first milestone (M1) works on one computer and is installed from a checkout ([`docs/getting-started.md`](docs/getting-started.md)); the specification is still a draft.

## Language

- **Write everything in the repository in English**: commit messages, pull request titles and descriptions, code comments, identifiers, log and error messages, test names.
- **What a person reads in the terminal is in English and in Chinese** (decision 0054), both in `packages/local/src/cli/words/` (a host's page of `batolin guide`: in its adapter's `guide.ts`, as `guide-host.<host>`). The English is the source. A change to an English text there looks at its Chinese in the same pull request, then records that with `node scripts/words.ts <catalogue>.<key>` (in `packages/local`); the page to confirm is reviewed in both, as a matter of security. A command that has no Chinese yet stays English throughout; what stands before a command and is not of it (the notices about the account, that batolin is still starting) goes by the person.
- **The specification is written in Chinese** under `docs/zh-CN/`. An English edition will be added at the same paths under `docs/` once the specification settles; until then do not start one piecemeal.
- **The getting-started guide has two editions**: `docs/getting-started.md` (English) and `docs/zh-CN/getting-started.md` (Chinese), section for section. A change to one changes the other in the same pull request. Commands, options and the program's output stay in English in both.

## Where the docs are, and which one wins

| Path | Contents |
|---|---|
| `docs/zh-CN/spec/` | Specification. **Behavior is defined here.** |
| `docs/zh-CN/process/v1-scope.md` | What the first version includes and leaves out, and in what order it is built. |
| `docs/zh-CN/process/decisions/` | Decision records: why a design is the way it is. |
| `docs/zh-CN/process/walkthroughs/` | Step-by-step walkthroughs of the specification on concrete scenarios. |
| `docs/zh-CN/process/open-questions.md` | What is deferred, undecided, or not yet backed by evidence. |
| `docs/zh-CN/research/` | Public technical research and probe records. |

Competitor analysis, market and product snapshots, product positioning, pricing and commercial strategy belong in the internal repository, not here.

Read the specification sections relevant to the task before implementing. Check `v1-scope.md` before building something: the specification describes more than the first version includes.

## Rules

- **Spec first.** A change in behavior updates the specification in the same pull request.
- **Incompatible changes** to the message envelope, the local protocol or the rules format start with a decision record in `docs/zh-CN/process/decisions/`.
- **The specification is a draft.** It still carries some process notes; do not add more. Dates, revision rounds, "it used to be X, now Y" and review notes go in decision records or the pull request, not in the specification.
- **Use the specification's terms** (line, seat, instance, source, subject, Thread, rule, device, holder device, …). Do not invent synonyms.
- **Guardrail or boundary.** The specification marks every limit as one or the other (section 8). Keep doing so; never describe a guardrail as a security boundary.
- **Never commit** secrets, internal addresses, or unrelated personal information. Examples and test data are fictional. The repository will be published with its full history.

## Checks

Run `pnpm check` (typecheck, lint, tests) before pushing; GitHub Actions runs the same scripts on a pull request. A real-machine test that runs its own batolin against a host's real data sets `adapters.<host>.claim` to `"launched"` so it never claims the user's sessions (see CONTRIBUTING). Layout and tools: `docs/zh-CN/process/decisions/0002-implementation-baseline.md`.

## Commits

- Conventional Commits, scoped by area: `feat(local): …`, `fix(cli): …`, `docs(spec): …`.
- Every commit needs a `Signed-off-by` from a person (DCO). The sign-off is that person's certification, not yours: add it (`git commit -s`, with their name and email as the commit author) only when the person you work for has asked you to commit the change on their behalf. Never sign off on your own, and never sign off as a tool.
- Do not add trailers that attribute a commit to an AI tool.
- The repository is [github.com/fluxvita/batolin](https://github.com/fluxvita/batolin); issues and pull requests are taken there only, and the GitLab repository is a mirror.
- Changes reach `main` only through pull requests, which a maintainer squash-merges.
- What is written on a pull request or an issue is public: technical content only, in English.
- Split unrelated changes into separate commits. Commit only when asked.
