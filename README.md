# batolin

English · [简体中文](README.zh-CN.md)

batolin is the part of an agent infrastructure that provides **message channels and resource scheduling** for agent sessions.

- **Message channels.** Sessions, and external events and sessions, exchange messages by name and by subject.
- **Resource scheduling.** Agent sessions running on different machines become resources that can be scheduled: they have names and a visible status, can be started and stopped, and can be woken by a message.

batolin does not call a model and does not decide who does what; it gives a scheduler (a session acting as a hub, a script, or a person) the means to do so. It does not replace the host you use: sessions keep running in Claude Code or another harness, with that host's own interface.

The name comes from *baton* and *line*: work is passed along a line like a baton in a relay.

## Status

First milestone (M1): **one person, one computer, several agents.** On one machine, Claude Code sessions can be named as seats, hand work to each other and wait for it, and a seat can be started when a message arrives for it. The parts for several computers (the cloud) are in the code but not ready for use yet.

Hosts: Claude Code only. Tested on macOS; Linux should work by design but has not been tested yet.

- Getting started on one computer: [`docs/getting-started.md`](docs/getting-started.md)
- Specification (Chinese): [`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md)
- Scope of the first version and its milestones: [`docs/zh-CN/process/v1-scope.md`](docs/zh-CN/process/v1-scope.md)
- All documents: [`docs/zh-CN/README.md`](docs/zh-CN/README.md)

## Install from a checkout

Requires Node.js 24 or later and pnpm (the version is pinned in `package.json`).

```sh
pnpm install
pnpm cli:install          # writes ~/.local/bin/batolin; --bin-dir <directory> to put it elsewhere
```

The `batolin` it writes is a small script that runs this checkout's command line with the Node.js you installed it with. It works the same from a terminal and from a Claude Code session. If the directory is not on your `PATH`, the install says which line to add to your shell's configuration; it does not change that configuration itself.

**Upgrade:**

```sh
git pull
pnpm install
pnpm cli:install          # again; required after changing Node.js versions
batolin local stop        # the running local process keeps its old code until stopped
```

**Uninstall:**

```sh
batolin local stop
pnpm cli:uninstall        # removes only the batolin that cli:install wrote; --bin-dir as above
```

Your data directory (`~/.batolin`) is left as it is. Why it is done this way: [`docs/zh-CN/process/decisions/0015-install-from-checkout.md`](docs/zh-CN/process/decisions/0015-install-from-checkout.md).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Security issues: [`SECURITY.md`](SECURITY.md).

## License

[Apache-2.0](LICENSE)
