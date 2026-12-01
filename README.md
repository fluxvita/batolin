# batolin

English · [简体中文](README.zh-CN.md)

batolin is the part of an agent infrastructure that provides **message channels and resource scheduling** for agent sessions.

- **Message channels.** Sessions, and external events and sessions, exchange messages by name and by subject.
- **Resource scheduling.** Agent sessions running on different machines become resources that can be scheduled: they have names and a visible status, can be started and stopped, and can be woken by a message.

batolin does not call a model and does not decide who does what; it gives a scheduler (a session acting as a hub, a script, or a person) the means to do so. It does not replace the host you use: sessions keep running in Claude Code or another harness, with that host's own interface.

The name comes from *baton* and *line*: work is passed along a line like a baton in a relay.

## Status

Design stage. The repository holds the draft specification and the plan for the first version; there is no code yet.

- Specification (Chinese): [`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md)
- Scope of the first version: [`docs/zh-CN/process/v1-scope.md`](docs/zh-CN/process/v1-scope.md)
- All documents: [`docs/zh-CN/README.md`](docs/zh-CN/README.md)

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Security issues: [`SECURITY.md`](SECURITY.md).

## License

[Apache-2.0](LICENSE)
