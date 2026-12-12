# Release pages

One file per version, `<version>.md`, written by the release manager before the version commit ([`RELEASING.md`](../../RELEASING.md)): the part of the GitHub Release page the changesets cannot give. `scripts/release-notes.ts` puts the install command after its introduction, and "What's new", "Groundwork for later versions" and every change after its sections.

```markdown
A prerelease of batolin 0.1: one person, one machine, several agent sessions (Claude Code, macOS). This one adds a web interface.

## Upgrading from 0.1.0-rc.2

- Run `btl start` once.
```

- **The introduction**: a sentence or two, what the release is and for whom. Required.
- **`## Upgrading from <the previous version>`**: what someone upgrading does, and what changes under them. Required, also when there is nothing to do (say so).
- Any further section (`## Known issues`, say) follows it.

Required from 0.1.0-rc.3 on; the pages of 0.1.0-rc.0 to rc.2 were written by hand on GitHub.
