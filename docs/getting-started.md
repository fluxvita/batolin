# Getting started on one computer

This walks through batolin on a single machine: two Claude Code sessions that hand work to each other, one of them on a second Claude account, and a third seat that batolin starts only when a message arrives for it.

Words used below:
- A **seat** is a named place a session takes part as, on a **line** (a group of seats; the default line is `default`).
- The **local process** is batolin's background process for your user on this machine. Commands start it when needed; it starts the Claude Code adapter that comes with batolin, which finds and starts Claude Code sessions.

Run the `batolin` commands below in your own terminal. A Claude Code session can run the setup commands for you (`start`, `account`, `hook`, `line use`); to let it, see [For agents](../README.md#for-agents-installing-batolin-for-your-user) in the README. The other commands that only you may run stay that way, and batolin refuses them from a session: among them `uninstall`, `ui`, `local stop`, `seat rebind` and `doctor --probe`. A session may also not take in a directory that does not look like an account, or one inside a repository's working tree (git, Mercurial, Jujutsu, Subversion), and may not run `btl start` after you ran `btl uninstall`.

## 1. Install

Requires Node.js 24 or later and Claude Code (`claude` on your `PATH`).

```sh
npm install --global @fluxvita/batolin@next
```

Only a prerelease is published so far, hence `@next`; once a stable version is out, drop `@next`. The package installs `batolin` and `btl`, its short name; this page uses `btl`. Under a Node.js version manager (fnm, nvm), the install belongs to the Node.js version you installed with: after changing Node.js versions, install batolin again and run `btl start`. To work on batolin itself, install it from a checkout instead: see [From a checkout](../README.md#from-a-checkout) in the README.

## 2. `btl start`

```sh
btl start
```

Installing starts nothing; `btl start` does the rest, and running it again comes to the same (after an upgrade, after adding a Claude account):

1. It starts batolin's local process, or replaces one of another version.
2. It lists your Claude accounts: the default one (`~/.claude`), those you took in before, the accounts your running Claude Code sessions use, and directories under your home directory that look like accounts (listed, not selected). Move with the arrow keys, toggle with Space, and press Enter; the last item adds the path of an account it did not find. Ctrl-C or Ctrl-D cancels without changing anything. Each account taken in is written into batolin's configuration (`~/.batolin/config.json`, `adapters.claude-code.scan`) and gets batolin's hook in its `settings.json` (backed up first). The hook tells a session at its start how to use batolin, and lets messages wait for the start of its next turn instead of interrupting it. Each account also gets a batolin skill (`skills/batolin/SKILL.md` in its configuration directory): Claude Code reads it when a task is about handing work to other sessions, and it points the session to `batolin guide`.
3. The first time only, it asks for the current line, the line that commands act on when you name none (Enter for `default`); it does not depend on the directory you run it in. It writes that line's default rules file (`~/.batolin/lines/<line>/rules.json`). Later runs just show the current line; `btl line use <line>` changes it.
4. It checks everything (`btl doctor`), lists errors and warnings, counts the notes (`btl doctor` shows them), and says what to do next.

Not in a terminal (for example when a Claude Code session runs it for you), it asks nothing: `btl start --yes` takes in what it would select, `--account <config directory>` (repeated) names the accounts, `--line <line>` the line.

Later: `btl account add <config directory>` and `btl account rm <config directory>` take one account in or out; `btl line use <line>` changes the current line; `btl uninstall` takes the hooks out and stops batolin (`--purge` deletes the data directory too).

## 3. Before the sessions: trust and permissions

**Trust.** Claude Code refuses to start a session in a directory nobody has accepted yet, and remembers this per project (a git repository counts as its own project, even inside one you trusted) and per configuration directory. In each directory your sessions will work in, run `claude` once with each account you will use there, and accept the trust prompt.

**Permissions.** A background session has nobody to approve a command, so allow batolin's commands beforehand, either in that account's `settings.json`:

```json
{ "permissions": { "allow": ["Bash(batolin:*)"] } }
```

or, for a seat batolin starts, in its `start.argv`: `["claude", "--allowedTools", "Bash(batolin:*)"]`.

**Background sessions and `PATH`.** Claude Code runs background sessions in a background service, and every background session gets the environment of the command that first started that service, not the environment of the command you start it with. If `batolin` is not on that `PATH`, the hint a session gets at its start names the command by its full path instead (with npm, Node.js followed by batolin's script). To have `batolin` there, stop your background sessions (the service exits once none is left) and start the next one from a terminal where `batolin` is on your `PATH`.

## 4. Open two sessions and name them

In two terminals:

```sh
claude                                              # your usual account
CLAUDE_CONFIG_DIR=/home/alice/.claude-work claude   # the second account
```

In the first session, run `/rename default:orch`; in the second, `/rename default:review`. A session is taken for a seat only when its name is `<line>:<seat>`; a name without the colon is not. Instead of renaming, the agent in a session can register it itself: `batolin seat register default:review`. A seat registered this way keeps its name if the session is renamed later. It takes a few seconds: the adapter looks for new sessions every 2 seconds. Then:

```sh
batolin status
```

lists `orch` and `review` with their state (`idle` while waiting for you).

The hint a session gets at its start cannot know its name yet, so it says: if this session's name has the form `<line>:<seat>`, it is that seat. Once it is taken, it is told which seat it is, at the start of the turn its first message begins (with the hook installed, section 2).

**The line's rules.** `btl start` wrote the line's rules file with the default rules: `~/.batolin/lines/default/rules.json` here (for a line not set up with `btl start`, batolin writes it the first time a seat appears on it). Open it to see the limits in effect; change it to change them (`batolin rules check` reports a problem). `batolin rules show` prints the rules a line goes by now, with the defaults that only leaving a key out can say explained. To set a line's rules before any session is on it, `batolin line init <line>` writes its default file first. To go back to the defaults, delete the file, then run `batolin rules forget <line>`: it writes the default file again.

## 5. Hand work over and wait for it

The sessions learn how to use batolin from `batolin guide`. In `orch`, ask for example:

> Run `batolin guide`. Then ask the review seat to review the change in src/parser.ts, wait until it is done, and tell me what it said.

`orch` sends with `batolin send review -`, gets a message id, and waits with `batolin wait review --until idle --after <id>`. The message appears in the `review` session as a block starting with `batolin <id> from seat orch`; `review` does the work and answers with the `reply:` line the block shows (`batolin reply <id>`, the answer on standard input), which arrives in `orch` the same way. A message sent while `review` is in a turn is put into that turn.

A message arrives wrapped twice: batolin's own batch (its first line says the messages come from other agents or sources, not from you), and Claude Code's note that it came from another session and is not your approval for anything. Both are there so the receiving model treats it as a request from a colleague, not as you speaking.

`batolin log` shows each step (accepted, handed to the session, read). `batolin queue <seat>` shows what a seat has not finished.

## 6. A seat started by a message

First trust its working directory, with the account the seat will use (section 3):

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
- After upgrading Claude Code, `batolin doctor` may note that this version has not been probed for `turn`: messages still arrive, when the session is idle or when it takes them. `batolin doctor --probe` (it starts a test session and uses a little of your quota) enables `turn`.
- A session not listed by `batolin status`: check its name is exactly `default:<seat>`, and that its account is one batolin looks in: `btl account ls` lists them, `btl account add <config directory>` adds one.
- `batolin log --seat <seat>` shows what happened to that seat's messages.
- To stop the local process for a while: `batolin local stop`. Sessions batolin started keep running and are taken up again by the next local process. To stop everything, including those sessions, and take the hooks out: `btl uninstall` (`btl start` enables batolin again).
