# batolin

English · [简体中文](README.zh-CN.md)

**Your agent sessions hand work to each other by name, and tell you when they need you.** No copying text between windows, no checking who is done.

> **Are you an agent**, asked to install batolin? Follow [docs/install-for-agents.md](docs/install-for-agents.md), as plain text: <https://raw.githubusercontent.com/fluxvita/batolin/main/docs/install-for-agents.md>

![batolin's page: the seats of a line, what each is doing, and the messages between them](docs/assets/board.png)

## What people use it for

**Hand work over, and be told when it is done.** Tell one session "ask review to look at this change, and go on when it has answered". It sends the message, does something else or ends its turn, and is woken by the answer. A seat can also be started only when a message comes for it.

**A session comes to you.** It needs a decision, or the work is finished: it writes to you, and you answer on one page for all of them, without looking for the window. You can write to any of your seats there too, quote a message, and attach a text file.

**Several computers.** Sessions on your laptop and on the machine under your desk are on one line, over your local network. What was sent while one was asleep arrives when it is back, within 14 days by default.

A session that takes part is a **seat**, with a name. A group of seats is a **line**, one per project for example. batolin calls no model and does not decide who does what: your sessions do, or you do. They go on running in their own programs, as before.

## Try it

You need macOS, Node.js 24 or later, and Claude Code, opened and logged in once.

```sh
npm install --global @fluxvita/batolin
btl start          # asks which accounts to connect; btl is short for batolin
btl ui             # the page
```

Open two sessions. Tell the first "Join batolin's line default as dev", the second the same as `review`. Then, in `dev`:

> Ask review to look at my last change, wait for the answer, and tell me what it said.

Or have it installed for you: tell a Claude Code session "install https://github.com/fluxvita/batolin". It asks you what it needs to know.

More, with a second account, seats that start by themselves and several computers: [Getting started](https://github.com/fluxvita/batolin/blob/v0.4.1/docs/getting-started.md).

## Which programs it works with

| | Sessions you open yourself | Seats batolin starts | How far it was tried |
|---|---|---|---|
| **Claude Code** | yes | yes | used every day |
| **dsh** 0.3 | yes, with batolin's plugin | yes | used on a real dsh |
| **Antigravity** | `agy`: yes; a window that is open shows a message once you enter the conversation again. The desktop app: a message waits until you next write there | yes, by `agy` | used on a real Antigravity |
| **Codex** | no | for trying out | on a real Codex, with a stand-in for the model: messages, answers, and going on after a restart, by a seat without a sandbox. Whether a seat in its sandbox can answer is not verified |
| **OpenCode** 2.6 | no | for trying out | the same on a real OpenCode, with a stand-in for the model. With a real model once, by a seat that only reads |

`btl guide --host <name>` says for each what it may do, what it costs and what does not work.

## What it does not do yet

- **macOS only, so far.** Linux should work by design; nobody has tried it from end to end.
- **One local network.** Computers on different networks, and colleagues on your line, are not ready.
- Between programs of the same user on one computer, batolin's limits are guardrails against a session that goes wrong. They are no security boundary: see [SECURITY.md](SECURITY.md).
- A session decides for itself when to write to you, and does not always get it right.

## Install

```sh
npm install --global @fluxvita/batolin
```

This installs the latest release; `@fluxvita/batolin@next` installs the latest prerelease. Requires Node.js 24 or later.

The package also installs `btl`, a short name for `batolin`: `btl status` is `batolin status`. What batolin writes for you and for sessions (the guide, hints, the hooks it installs) always says `batolin`.

Then run `btl start`: it is all getting started takes, and running it again comes to the same. Run it again after an upgrade (it replaces a local process of the old version) and after adding a Claude account. To add or remove an account later on its own: `btl account add <config directory>`, `btl account rm <config directory>`, `btl account ls`.

Under a Node.js version manager (fnm, nvm), a global npm install belongs to the Node.js version it was installed with. After changing Node.js versions, install batolin again and run `btl start`. The hooks need no reinstalling: they run the data directory's own entry (`~/.batolin/bin/batolin`), which the local process points at the batolin running it.

**Upgrade:**

```sh
npm install --global @fluxvita/batolin
btl start
```

**Uninstall:**

```sh
btl uninstall             # takes the hooks out and stops batolin, asking first
npm uninstall --global @fluxvita/batolin
```

`btl uninstall` keeps your data directory (`~/.batolin`); `btl start` carries on from it. `btl uninstall --purge` deletes it too (a device joined to a cloud is revoked first).

## For agents: installing batolin for your user

The steps are on a page of their own: [docs/install-for-agents.md](docs/install-for-agents.md) ([as plain text](https://raw.githubusercontent.com/fluxvita/batolin/main/docs/install-for-agents.md)). Read it before you run anything.

## Documents

- Getting started, on one computer and then on several through a LAN hub: [`docs/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.4.1/docs/getting-started.md); in Chinese, [`docs/zh-CN/getting-started.md`](https://github.com/fluxvita/batolin/blob/v0.4.1/docs/zh-CN/getting-started.md)
- Specification (Chinese): [`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md)
- Scope of the first version and its milestones: [`docs/zh-CN/process/v1-scope.md`](docs/zh-CN/process/v1-scope.md)
- All documents: [`docs/zh-CN/README.md`](docs/zh-CN/README.md)

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Questions and discussion: [issues](https://github.com/fluxvita/batolin/issues) and [discussions](https://github.com/fluxvita/batolin/discussions). Security issues: [`SECURITY.md`](SECURITY.md).

### From a checkout

To work on batolin itself, install the command from a checkout instead of npm (uninstall the npm one first, so that only one `batolin` is on your `PATH`).

Requires Node.js 24 or later and pnpm (the version is pinned in `package.json`).

```sh
pnpm install
pnpm cli:install          # writes ~/.local/bin/batolin and btl; --bin-dir <directory> to put them elsewhere
```

The `batolin` it writes is a small script that runs this checkout's command line with the Node.js you installed it with. It works the same from a terminal and from a Claude Code session. If the directory is not on your `PATH`, the install says which line to add to your shell's configuration; it does not change that configuration itself.

**Upgrade:**

```sh
git pull
pnpm install
pnpm cli:install          # again; required after changing Node.js versions
batolin start             # replaces the local process running the old code
```

**Uninstall:**

```sh
batolin uninstall         # takes the hooks out and stops batolin, asking first
pnpm cli:uninstall        # removes only the batolin and btl that cli:install wrote; --bin-dir as above
```

Your data directory (`~/.batolin`) is left as it is. Why it is done this way: [`docs/zh-CN/process/decisions/0015-install-from-checkout.md`](docs/zh-CN/process/decisions/0015-install-from-checkout.md).

## License

[Apache-2.0](LICENSE)
