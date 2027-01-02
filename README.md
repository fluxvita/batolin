<p align="center">
  <img src="docs/assets/readme-hero.webp" alt="batolin — Separate chambers. One line runs through. Held through every pause. Released at the rim. Still while work runs. One ripple for you." width="100%">
</p>

# batolin

**English** · [简体中文](README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/@fluxvita/batolin)](https://www.npmjs.com/package/@fluxvita/batolin)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![node](https://img.shields.io/node/v/@fluxvita/batolin)](https://www.npmjs.com/package/@fluxvita/batolin)

**Your agent sessions hand work to each other by name, and come to you only when needed.**

No copying prompts between terminals, no checking who is done. Your sessions keep running in Claude Code, dsh, Antigravity, Codex, or OpenCode; batolin routes messages by name, queues turns while a seat is busy, wakes seats on demand, and gathers everything waiting for you on one page.

> **Are you an agent**, asked to install batolin? Follow [docs/install-for-agents.md](docs/install-for-agents.md), as plain text: <https://raw.githubusercontent.com/fluxvita/batolin/main/docs/install-for-agents.md>

![batolin's page: the seats of a line, what each is doing, and the messages between them](docs/assets/board.webp)

*A line (`web-app`) spanning two computers on one LAN: `lead` coordinates seats across `alice-laptop` and `alice-desktop`, while `review` surfaces its question in **For you** without hunting through terminal windows.*

## Why batolin

batolin is not an orchestration framework and does not replace your agent CLI: it connects the sessions you already run.

- **No model inside batolin.** Routing, rule checks, per-seat queues, wake limits, and delivery receipts are deterministic. Your sessions—or you—decide what to do next.
- **Native sessions, not a wrapper.** Every participating session is a named **seat** on a **line** (usually one per project) that keeps running inside its own program with its own UI, login, and sandbox—on one computer, across your own computers, or with invited collaborators on one local network (messages wait up to 14 days while a machine sleeps).
- **Quiet while work runs; one page when you are needed.** While a seat is busy, messages wait for its turn to end, for two minutes at most by default; if the turn is still running, they go in between two tool calls. `on_message` seats start only when work arrives. When a session needs a decision or finishes, it writes to **For you**—reply in place, quote a message (`#`), attach plain-text files, or write to up to five of your own seats at once.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-compare-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme-compare-light.svg">
  <img alt="Manual copy-paste across terminals versus batolin named handoffs: dev sends to review by name, the queue waits for turn end (up to two minutes by default) or wakes on_message, review replies to dev, and only one quiet ripple appears in For you when needed" src="docs/assets/readme-compare-light.svg" width="100%">
</picture>

*Instead of acting as the human clipboard between terminal windows, you stay out of the loop until a seat actually writes to **For you**.*

## Try it

> **Requirements:** macOS, Node.js 24 or later, and Claude Code (opened and logged in once).

```sh
npm install --global @fluxvita/batolin
btl start          # asks which accounts to connect; btl is short for batolin
btl ui             # opens the local web board
```

Open two Claude Code sessions. Tell the first `"Join batolin's line default as dev"`, and the second the same as `review`. Then, in `dev`:

> Ask review to look at my last change, wait for the answer, and tell me what it said.

Or have an agent install it for you: tell a Claude Code session `"install https://github.com/fluxvita/batolin"`. It settles what it can by itself, and tells you at the end what it chose.

Terminal output supports English and Chinese (`btl language zh`, `en`, or `system`).

More—second accounts, `on_message` seats, other hosts, multi-computer LAN hubs, and inviting another person onto your LAN hub: [Getting started](https://github.com/fluxvita/batolin/blob/v0.8.0/docs/getting-started.md).

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme-architecture-light.svg">
  <img alt="batolin architecture overview: native sessions in Claude Code, dsh, Antigravity, Codex, OpenCode, and other LAN machines connect to the deterministic batolin kernel (named routing and rules, per-seat queue and turn-boundary delivery, wake manager and 14-day LAN relay), surfacing in For you, Board and read-only transcript, and Ops guardrails" src="docs/assets/readme-architecture-light.svg" width="100%">
</picture>

- **Named routing with explicit rules.** Each line defines which seats may write to which, with per-sender rate limits. Changing the rules of a line shared through a hub takes its owner's passphrase; the page shows what a change widens before it is saved.
- **Turn-boundary delivery and `--notify`.** By default a message waits up to two minutes for a busy seat's turn to end; if the turn is still running, it goes in between two tool calls. Sending with `--notify` only asks batolin to notify the sender once the recipient finishes its turn or replies, so the sender can end its own turn instead of waiting. Inspect or remove waiting messages with `btl queue` and `btl queue drop`.
- **On-demand seats and LAN hub.** Declare seats with `on_message` so they use zero idle resources until addressed. Over a local network, a LAN hub keeps messages for sleeping machines (14 days by default), supports encrypted `btl hub backup` / `restore`, and lets you invite collaborators onto selected lines—nothing passes between you until you open a seat to them.
- **Inspectable without breaking flow.** Open any seat in `btl ui` for its live read-only transcript, delivery queue (including dropping waiting messages), and `Change session` recovery; open message threads beside the board, and check message counts and latency in `Ops` or `btl stats`.

![batolin's All lines overview: active lines in the center, shared devices on the left, and shared account quotas on the right](docs/assets/overview.webp)

*The **All lines** overview in `btl ui`: jump across projects (`⌘K`) while seeing shared devices on the left and account usage on the right.*

## Which programs it works with

| | Sessions you open yourself | Seats batolin starts | Ready to use & how far tried |
|---|---|---|---|
| **Claude Code** | yes | yes | Ready now; used every day |
| **dsh** 0.3 | yes, with batolin's plugin (Standard mode) | yes | Ready now; used on a real dsh |
| **Antigravity** | `agy`: yes; a window that is open shows a message once you enter the conversation again (or run `batolin listen`). The desktop app: a message waits until you next write there | yes, by `agy` | Ready now; used on a real Antigravity |
| **Codex** | no | for trying out | For trying out only: tested on a real Codex against a local mock model server (a stand-in, not a real LLM) for sending, replying, and resuming after a restart without a sandbox; replying from inside its sandbox is not yet verified with a real model |
| **OpenCode** 2.6 | no | for trying out | For trying out only: tested on a real OpenCode against a local mock model server (not a real LLM), and once with a real model in read-only mode. No live transcript view on the page |

`btl guide --host <name>` says for each what it may do, what it costs, and what does not work.

## What it does not do yet

- **macOS only, so far.** Linux should work by design; nobody has tried it from end to end. Windows is not supported.
- **One local network so far.** Computers across different networks (public cloud) are not ready yet. A computer joins one LAN hub at a time, and collaborator invitations and check codes are handled in the CLI rather than on the page.
- **Guardrails vs. security boundaries.** Between programs of the same user on one computer, batolin's limits are guardrails against a session that goes wrong, not a security boundary: see [SECURITY.md](SECURITY.md). On a LAN hub run by someone else, join only hubs run by people you trust: whoever runs a hub can read the messages on its lines and, if they mean to, send some into the sessions there—see the [guide](https://github.com/fluxvita/batolin/blob/v0.8.0/docs/getting-started.md#9-another-person-on-your-lan-hub).
- **Sessions decide when to write to you**, and do not always get it right. Read/answered state in **For you** is stored per computer, not synced across devices.
- **No external webhook/connector ingest yet.**

## Install, upgrade, uninstall

```sh
npm install --global @fluxvita/batolin     # latest release; @next for prerelease
btl start                                  # run again after upgrades or adding accounts
```

Requires Node.js 24 or later. The package also installs `btl`, a short name for `batolin`: `btl status` is `batolin status`. What batolin writes for you and for sessions (the guide, hints, the hooks it installs) always says `batolin`.

Add or remove accounts later: `btl account add <config directory>`, `btl account rm <config directory>`, `btl account ls`.

Under a Node.js version manager (`fnm`, `nvm`), a global npm install belongs to the Node.js version it was installed with. After changing Node.js versions, install batolin again and run `btl start`. The hooks need no reinstalling: they run `~/.batolin/bin/batolin`, which the local process points at the running batolin.

```sh
btl uninstall                              # removes hooks and stops batolin, asking first
npm uninstall --global @fluxvita/batolin
```

`btl uninstall` keeps your data directory (`~/.batolin`); `btl start` carries on from it. `btl uninstall --purge` deletes this computer's batolin data for good—every local line, its seats, messages, and rules, and this computer's device key. If this computer joined a LAN hub (or a cloud, once ready), it is revoked on that hub first: this computer's seat names there are released and messages waiting for them are dropped, while lines on the hub continue for other computers.

## For agents: installing batolin for your user

The steps are on a page of their own: [docs/install-for-agents.md](docs/install-for-agents.md) ([as plain text](https://raw.githubusercontent.com/fluxvita/batolin/main/docs/install-for-agents.md)). Read it before you run anything.

## Documents

- Getting started, on one computer and then on several through a LAN hub: [`docs/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.8.0/docs/getting-started.md); in Chinese, [`docs/zh-CN/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.8.0/docs/zh-CN/getting-started.md)
- Specification (Chinese): [`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md)
- Scope of the first version and its milestones: [`docs/zh-CN/process/v1-scope.md`](docs/zh-CN/process/v1-scope.md)
- UI demo without daemon or accounts: [`packages/local/demo/README.md`](packages/local/demo/README.md)
- All documents: [`docs/zh-CN/README.md`](docs/zh-CN/README.md)

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Questions and discussion: [issues](https://github.com/fluxvita/batolin/issues) and [discussions](https://github.com/fluxvita/batolin/discussions). Security issues: [`SECURITY.md`](SECURITY.md).

### From a checkout

To work on batolin itself, install the command from a checkout instead of npm (uninstall the npm one first, so that only one `batolin` is on your `PATH`). Requires Node.js 24 or later and pnpm (pinned in `package.json`).

```sh
pnpm install
pnpm cli:install          # writes ~/.local/bin/batolin and btl; --bin-dir <directory> to override
```

**Upgrade:** `git pull && pnpm install && pnpm cli:install && batolin start` (rerun `pnpm cli:install` after changing Node.js versions).

**Uninstall:** `batolin uninstall && pnpm cli:uninstall` (`~/.batolin` is left as it is).

Rationale: [`docs/zh-CN/process/decisions/0015-install-from-checkout.md`](docs/zh-CN/process/decisions/0015-install-from-checkout.md).

## License

[Apache-2.0](LICENSE)
