# batolin

English · [简体中文](README.zh-CN.md)

batolin lets your agent sessions hand work to each other and wait for each other, by name, instead of you copying text between them and checking who is done.

It is the part of an agent infrastructure that provides **message channels and resource scheduling** for agent sessions:

- **Message channels.** Sessions, and external events and sessions, exchange messages by name and by subject.
- **Resource scheduling.** Sessions become resources with names and a visible status, that can be started and stopped, and woken by a message.

batolin does not call a model and does not decide who does what: a scheduler (a session acting as a hub, a script, or you) decides, and batolin carries it out. Sessions keep running in Claude Code, with its own interface; batolin does not replace it.

The name comes from *baton* and *line*: work is passed along a line like a baton in a relay.

## Who it is for

1. **One person, several accounts, one computer.** Several Claude Code sessions, possibly on different Claude accounts, on your machine.
2. **One person, several computers and accounts.** The same, with sessions spread over your machines.
3. **An organization, many computers and accounts.** Colleagues bring their own sessions into a shared line.

**0.1 is the first milestone and covers the first case only.** The second and third need the cloud part, which is being built and is not ready for use yet; all three are in the scope of the first version.

## Try it

You need Node.js 24 or later and Claude Code (`claude` on your `PATH`). In your own terminal:

```sh
npm install --global @fluxvita/batolin@next   # a prerelease for now, hence @next
btl start                                     # btl is batolin's short name
```

`btl start` starts batolin's local process, finds your Claude accounts and asks once which to take in (it installs batolin's hook into each), asks which line this project is on (here `default`), and checks everything. Then open two Claude Code sessions, in two terminals, and name them: in the first run `/rename default:orch`, in the second `/rename default:review`. A few seconds later `btl status` lists both as seats. Then, in `orch`, ask:

> Run `batolin guide`. Then ask the review seat to review the change in src/parser.ts, wait until it is done, and tell me what it said.

`orch` sends the request to `review`, which does the work and replies; `orch` waits for the reply and tells you. Allow the `batolin` commands when Claude Code asks.

The line's rules, with the defaults, are in `~/.batolin/lines/<line>/rules.json`; `btl rules show` prints what is in effect.

The full walkthrough, with a second Claude account, a seat batolin starts when a message arrives for it, and what to do when something does not work: [`docs/getting-started.md`](docs/getting-started.md).

### Let your agent set it up

You can ask the Claude Code session you are in to do the setup for you:

> Install batolin: run `npm install --global @fluxvita/batolin@next`, then `btl start --yes --line <line>`, and show me the output.

Claude Code asks you to allow each command first; look at it before you allow it. To take in another Claude account, give the agent its configuration directory and ask it to add `--account <directory>`. `btl start --yes` takes in the accounts it can be sure of (the default one, those already taken in, and those your running sessions use) and leaves the others to you.

A session becomes a seat in either of two ways: you rename it (`/rename <line>:<name>`), or the agent registers it itself with `btl seat register <line>:<name>`. A seat registered this way keeps its name if the session is renamed later.

`btl uninstall` stays a command for your own terminal: it stops sessions batolin started and cannot be undone by the agent.

## Status and limits

- **A prerelease.** 0.1 is published as a release candidate (`@next`); commands and files may still change before the release.
- **Claude Code only.** It is the only host with an adapter so far.
- **Tested on macOS.** Linux should work by design but has not been tried end to end.
- **One computer.** The cloud (several computers, colleagues) is in the code but not ready for use.
- Within one operating-system user on one computer, batolin's limits are guardrails against a session that goes wrong, not a security boundary: see [`SECURITY.md`](SECURITY.md).

## Install

```sh
npm install --global @fluxvita/batolin@next
```

Only a prerelease is published so far, hence `@next`; once a stable version is out, drop `@next`. Requires Node.js 24 or later.

The package also installs `btl`, a short name for `batolin`: `btl status` is `batolin status`. What batolin writes for you and for sessions (the guide, hints, the hooks it installs) always says `batolin`.

Then run `btl start`: it is all getting started takes, and running it again comes to the same. Run it again after an upgrade (it replaces a local process of the old version) and after adding a Claude account. To add or remove an account later on its own: `btl account add <config directory>`, `btl account rm <config directory>`, `btl account ls`.

Under a Node.js version manager (fnm, nvm), a global npm install belongs to the Node.js version it was installed with. After changing Node.js versions, install batolin again and run `btl start`. The hooks need no reinstalling: they run the data directory's own entry (`~/.batolin/bin/batolin`), which the local process points at the batolin running it.

**Upgrade:**

```sh
npm install --global @fluxvita/batolin@next
btl start
```

**Uninstall:**

```sh
btl uninstall             # takes the hooks out and stops batolin, asking first
npm uninstall --global @fluxvita/batolin
```

`btl uninstall` keeps your data directory (`~/.batolin`); `btl start` carries on from it. `btl uninstall --purge` deletes it too (a device joined to a cloud is revoked first).

## Documents

- Getting started on one computer: [`docs/getting-started.md`](docs/getting-started.md)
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
