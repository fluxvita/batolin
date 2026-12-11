# Getting started on one computer

This walks through batolin on a single machine: two Claude Code sessions that hand work to each other, one of them on a second Claude account, and a third seat that batolin starts only when a message arrives for it.

Words used below:
- A **seat** is a named place a session takes part as, on a **line** (a group of seats; the default line is `default`).
- The **local process** is batolin's background process for your user on this machine. Commands start it when needed; it starts the Claude Code adapter that comes with batolin, which finds and starts Claude Code sessions.

Run the `batolin` commands below in your own terminal, not inside a Claude Code session: some of them are for you only, and batolin refuses them from a session.

## 1. Install and check

Requires Node.js 24 or later and Claude Code (`claude` on your `PATH`).

```sh
npm install --global @fluxvita/batolin@next
```

Only a prerelease is published so far, hence `@next`; once a stable version is out, drop `@next`. npm puts `batolin` in its global `bin` directory, which is on your `PATH` when npm's global commands are. Under a Node.js version manager (fnm, nvm), that directory belongs to the Node.js version you installed with: after changing Node.js versions, install batolin again and run `batolin local stop` (the hooks of section 3 need no reinstalling). To work on batolin itself, install it from a checkout instead: see [From a checkout](../README.md#from-a-checkout) in the README.

Then:

```sh
batolin doctor
```

Installing starts nothing: the local process is not running until a command needs it, and `batolin doctor` is the first here that does. It starts the local process if needed and checks the data directory (`~/.batolin`), the local process, `config.json` and the rules, and the adapters. Expect `built-in adapter: claude-code running` and no `error:` lines; the exit code is 0 when nothing is wrong. Right after the local process starts, the adapter may show `starting` for a few seconds: run `batolin doctor` again.

## 2. Your second Claude account

batolin looks for sessions in your default Claude configuration directory. To have it look in another one as well (a second account), list it in `~/.batolin/config.json`:

```json
{
  "version": 1,
  "adapters": {
    "claude-code": { "scan": [{ "CLAUDE_CONFIG_DIR": "/home/alice/.claude-work" }] }
  }
}
```

Each entry is one account's environment; `CLAUDE_CONFIG_DIR` is the variable that picks the account.

After changing `config.json`, run `batolin status`: the local process takes the new configuration up at once (otherwise within 60 seconds). `batolin rules check` reports a problem in the file.

## 3. Install batolin's hook in Claude Code

The hook tells a session at its start how to use batolin, and lets messages wait for the start of its next turn instead of interrupting it. One command installs it for every account batolin looks for sessions in: your default configuration directory, and those `config.json` lists (section 2):

```sh
batolin hook install
```

It lists each directory's `settings.json` with what it would do there, then asks once (Enter installs them all); each file is backed up and written on its own, and a directory that is not there yet is skipped (open Claude Code once with that account first). To install into some directories only, name them: `batolin hook install --config-dir /home/alice/.claude-work`, repeated for more. `batolin doctor` warns about any of these directories without the hook. To add it by hand instead, `batolin hook print` prints what to paste. The hook runs the data directory's own entry, `~/.batolin/bin/batolin`, which the local process points at the Node.js and batolin running it each time it starts: changing Node.js versions or upgrading batolin needs no reinstalling of the hook. `batolin doctor` warns if that entry is missing or points at a batolin that is gone, of another version, or in a temporary place. `batolin hook uninstall` takes the hooks out again.

## 4. Before the sessions: trust and permissions

**Trust.** Claude Code refuses to start a session in a directory nobody has accepted yet, and remembers this per project (a git repository counts as its own project, even inside one you trusted) and per configuration directory. In each directory your sessions will work in, run `claude` once with each account you will use there, and accept the trust prompt.

**Permissions.** A background session has nobody to approve a command, so allow batolin's commands beforehand, either in that account's `settings.json`:

```json
{ "permissions": { "allow": ["Bash(batolin:*)"] } }
```

or, for a seat batolin starts, in its `start.argv`: `["claude", "--allowedTools", "Bash(batolin:*)"]`.

**Background sessions and `PATH`.** Claude Code runs background sessions in a background service, and every background session gets the environment of the command that first started that service, not the environment of the command you start it with. If `batolin` is not on that `PATH`, the hint a session gets at its start names the command by its full path instead (with npm, Node.js followed by batolin's script). To have `batolin` there, stop your background sessions (the service exits once none is left) and start the next one from a terminal where `batolin` is on your `PATH`.

## 5. Open two sessions and name them

In two terminals:

```sh
claude                                              # your usual account
CLAUDE_CONFIG_DIR=/home/alice/.claude-work claude   # the second account
```

In the first session, run `/rename default:orch`; in the second, `/rename default:review`. A session is taken for a seat only when its name is `<line>:<seat>`; a name without the colon is not. It takes a few seconds: the adapter looks for new sessions every 2 seconds. Then:

```sh
batolin status
```

lists `orch` and `review` with their state (`idle` while waiting for you).

The hint a session gets at its start cannot know its name yet, so it says: if this session's name has the form `<line>:<seat>`, it is that seat. Once it is taken, it is told which seat it is, at the start of the turn its first message begins (with the hook installed, section 3).

**The line's rules.** The first time a seat appears on a line, batolin writes the line's rules file with the default rules: `~/.batolin/lines/default/rules.json` here. Open it to see the limits in effect; change it to change them (`batolin rules check` reports a problem). `batolin rules show` prints the rules a line goes by now, with the defaults that only leaving a key out can say explained. To set a line's rules before any session is on it, `batolin line init <line>` writes its default file first. To go back to the defaults, delete the file, then run `batolin rules forget <line>`: it writes the default file again.

## 6. Hand work over and wait for it

The sessions learn how to use batolin from `batolin guide`. In `orch`, ask for example:

> Run `batolin guide`. Then ask the review seat to review the change in src/parser.ts, wait until it is done, and tell me what it said.

`orch` sends with `batolin send review -`, gets a message id, and waits with `batolin wait review --until idle --after <id>`. The message appears in the `review` session as a block starting with `batolin message`; `review` does the work and answers with the `reply:` line the block shows (`batolin send orch --reply-to <id> -`), which arrives in `orch` the same way. A message sent while `review` is in a turn is put into that turn.

A message arrives wrapped twice: batolin's own block (with a note that it is not an instruction from you), and Claude Code's note that it came from another session and is not your approval for anything. Both are there so the receiving model treats it as a request from a colleague, not as you speaking.

`batolin log` shows each step (accepted, handed to the session, read). `batolin queue <seat>` shows what a seat has not finished.

## 7. A seat started by a message

First trust its working directory, with the account the seat will use (section 4):

```sh
cd /home/alice/projects/app && claude    # accept the trust prompt, then exit
```

Then declare it in `~/.batolin/config.json`, next to `adapters`:

```json
{
  "seats": [
    {
      "name": "tester",
      "kind": "claude-code",
      "run": "on_message",
      "start": {
        "argv": ["claude", "--allowedTools", "Bash(batolin:*)"],
        "cwd": "/home/alice/projects/app",
        "prompt": "You are the tester seat. Run batolin guide, then do what the messages ask."
      }
    }
  ]
}
```

Run `batolin status` to have it taken up at once. In `orch`, ask:

> Ask the tester seat to run the unit tests and report the result, and wait for it.

`tester` has no session yet. batolin starts one within a second or so (`batolin status` shows it `starting`, then `working`), delivers the message, and the seat replies when done. With `restart: transient` (the default) it is started again for later messages.

If its directory was not trusted, `tester` shows as failed and `batolin doctor` says so: trust the directory as above, then `batolin seat clear tester`.

## When something does not work

- `batolin doctor` first. `built-in adapter: claude-code unavailable` means `claude` is not on the local process's `PATH`; `backoff` means the adapter keeps exiting (its output is in `~/.batolin/adapter-claude-code.log`). `batolin doctor --verbose` also lists what Claude Code's background service carries in its environment.
- After upgrading Claude Code, if `batolin doctor` warns that `turn` is not available, run `batolin doctor --probe`.
- A session not listed by `batolin status`: check its name is exactly `default:<seat>`, and that its configuration directory is the default one or listed in `adapters.claude-code.scan`.
- `batolin log --seat <seat>` shows what happened to that seat's messages.
- To stop everything: `batolin local stop`. Sessions batolin started keep running and are taken up again by the next local process.
