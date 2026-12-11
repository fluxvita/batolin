# @fluxvita/batolin

The `batolin` command: message channels and resource scheduling for agent sessions. Sessions, and external events and sessions, exchange messages by name and by subject; sessions become resources that can be started, stopped, watched and woken.

```sh
npm install --global @fluxvita/batolin@next
btl start          # the local process, your Claude accounts, the line, a check
batolin guide      # how a session uses batolin
```

Only a prerelease is published so far, hence `@next`; once a stable version is out, drop `@next`. Requires Node.js 24 or later. Under a Node.js version manager (fnm, nvm), a global install belongs to the Node.js version it was installed with: after changing versions, install it again and run `btl start` (the hooks need no reinstalling). To uninstall: `btl uninstall`, then `npm uninstall --global @fluxvita/batolin`. The documentation, the specification and the source are at [github.com/fluxvita/batolin](https://github.com/fluxvita/batolin).

Licensed under [Apache-2.0](LICENSE).
