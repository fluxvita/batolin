# @fluxvita/batolin

Your agent sessions (Claude Code, dsh, Antigravity; Codex and OpenCode for trying out) hand work to each other by name, and tell you when they need you. One page shows them all: `btl ui`.

What it does, with a picture, and what it does not do yet: [github.com/fluxvita/batolin](https://github.com/fluxvita/batolin).

```sh
npm install --global @fluxvita/batolin
btl start          # the local process, your Claude accounts, the line, a check
batolin guide      # how a session uses batolin
```

This installs the latest release; `@fluxvita/batolin@next` installs the latest prerelease. Requires Node.js 24 or later. Under a Node.js version manager (fnm, nvm), a global install belongs to the Node.js version it was installed with: after changing versions, install it again and run `btl start` (the hooks need no reinstalling). To uninstall: `btl uninstall`, then `npm uninstall --global @fluxvita/batolin`. The documentation, the specification and the source are at [github.com/fluxvita/batolin](https://github.com/fluxvita/batolin).

Licensed under [Apache-2.0](LICENSE).
