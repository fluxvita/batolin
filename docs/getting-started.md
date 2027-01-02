# Getting started

This guide has two parts and an appendix:

- **Part 1: one computer** (sections 1–7). Two Claude Code sessions hand work to each other, one of them on a second Claude account; a third seat is started by batolin only when a message arrives for it; and Antigravity's conversations and dsh's sessions take part next to Claude Code's.
- **Part 2: several computers** (sections 8 and 9). Computers of one local network join through a LAN hub, with Claude Code and Antigravity on any of them. Section 9 is about another person, with computers and accounts of their own, on a line of yours.
- **Appendix: handing it to your agent.** Prompts you can give your own agent (Claude Code, say) so it sets up what it is allowed to, one for each part and computer role.

Each section starts with **Who**: what your agent can do for you, and what you have to do yourself. batolin refuses the steps that are yours when a session tries them; that refusal is a guardrail against a session that goes wrong, not a security boundary.

Words used below:
- A **seat** is a named place a session takes part as, on a **line** (a group of seats; the default line is `default`).
- The **local process** is batolin's background process for your user on this machine. Commands start it when needed; it starts the adapters that come with batolin (Claude Code's, and Antigravity's or dsh's once you take them in), which find and start sessions.

Run the `batolin` commands below in your own terminal. A Claude Code session can run the setup commands for you (`start`, `account`, `hook`, `line use`, `line init`); to let it, see [Installing batolin for your user](install-for-agents.md). The other commands that only you may run stay that way, and batolin refuses them from a session: among them `uninstall`, `ui`, `local stop`, `seat rebind` and `doctor --probe`. A session may also not take in a directory that does not look like an account, or one inside a repository's working tree (git, Mercurial, Jujutsu, Subversion), and may not run `btl start` after you ran `btl uninstall`.

# Part 1: one computer

## 1. Install

**Who:** your agent can do this for you (see [Installing batolin for your user](install-for-agents.md)).

Requires Node.js 24 or later and Claude Code (`claude` on your `PATH`), opened and logged in once: `btl start` passes over an account Claude Code has not used yet. Antigravity is optional: its desktop app, its command line `agy`, or both. So is dsh 0.3 (section 7.2).

```sh
npm install --global @fluxvita/batolin
btl --version
```

`btl --version` should print the version `npm view @fluxvita/batolin version --prefer-online` gives. If it prints an older one, npm installed from metadata it had cached: install that exact version, `npm install --global @fluxvita/batolin@<version>`.

This installs the latest release; `@fluxvita/batolin@next` installs the latest prerelease. The package installs `batolin` and `btl`, its short name; this page uses `btl`. Under a Node.js version manager (fnm, nvm), the install belongs to the Node.js version you installed with: after changing Node.js versions, install batolin again and run `btl start`. To work on batolin itself, install it from a checkout instead: see [From a checkout](../README.md#from-a-checkout) in the README.

## 2. `btl start`

**Who:** your agent can do this for you, off a terminal, with the accounts you name (see the end of this section).

```sh
btl start
```

Installing starts nothing; `btl start` does the rest, and running it again comes to the same (after an upgrade, after adding a Claude account):

1. It starts batolin's local process, or replaces one of another version.
2. It lists your Claude accounts: the default one (`~/.claude`), those you took in before, the accounts your running Claude Code sessions use, and directories under your home directory that look like accounts (listed, not selected). Move with the arrow keys, choose with Space, and press Enter; the last item adds the path of an account it did not find. The default one and those taken in before stay in. `btl account rm` takes out one taken in before; the default one cannot be taken out, only batolin's hooks in it: `btl hook uninstall --config-dir ~/.claude`, and the next `btl start` puts them back. Other hosts it finds, Antigravity and dsh, are a question each, No unless you say otherwise. It asks all of this, and step 3, before it writes anything: Ctrl-C or Ctrl-D at any of these questions gives up without changing anything. What is in already is not asked about again. Each account taken in is written into batolin's configuration (`~/.batolin/config.json`, `adapters.claude-code.scan`) and gets batolin's hook in its `settings.json` (backed up first). The hook tells a session at its start how to use batolin, and lets messages wait for the start of its next turn instead of interrupting it. Each account also gets a batolin skill (`skills/batolin/SKILL.md` in its configuration directory): Claude Code reads it when a task is about handing work to other sessions, and it points the session to `batolin guide`.
3. The first time only, it asks you to pick a default line, the current line: the one your commands act on when you name none (Enter for `default`; a session's commands without a line act on `default`, so an agent names the line, for example `btl status <line>`); it does not depend on the directory you run it in. It writes that line's default rules file (`~/.batolin/lines/<line>/rules.json`). Later runs just show the current line; `btl line use <line>` changes it.
4. It checks everything (`btl doctor`), lists errors and warnings, counts the notes (`btl doctor` shows them), and says what to do next.
5. In your own terminal, once and only if the check found no errors, it asks whether you use several computers together. Enter is "Not now"; section 8 is about the other answers, and `btl start --several` comes back to them any time.

If Antigravity's data directory (`~/.gemini/antigravity` or `~/.gemini/antigravity-cli`) exists, it also asks "Should batolin work with Antigravity too?", unless you took it in before; section 7 says what Yes does. Until you have opened Antigravity once (there is no `~/.gemini/config` yet), it says so instead of asking.

Not in a terminal (for example when a Claude Code session runs it for you), it asks nothing: `btl start --yes` takes in what it would select (the default account, those taken in before, and the accounts running Claude Code sessions use), `--account <config directory>` (repeated) names the accounts: those of running sessions are then left out, while the default one (`~/.claude`, where it is there) and those taken in before are taken in all the same; `--line <line>` the line. Off a terminal it never takes Antigravity in; `btl account add --host antigravity --yes` does (section 7).

Later: `btl account add <config directory>` and `btl account rm <config directory>` take one account in or out; `btl line use <line>` changes the current line; `btl language en`, `zh` or `system` chooses the language batolin speaks to you in the terminal (from 0.4.0 on); `btl uninstall` takes the hooks out and stops batolin (`--purge` deletes the data directory too).

**Going back to the version before.** On a computer without a hub, install the version before again, and it goes on with the same data. On the hub's computer, an upgrade to 0.7.0 changes the form of the hub's data, and keeps a copy of it first, for 14 days; `btl start` says so. To go back within that time, do not uninstall yet: run `btl local go-back`, which says what will be gone, puts the copy in place and names the commands to run next. `btl local go-back --undo` takes it back. The copy holds names, rules, accounts and the hub's key, and no messages; only you can read it. If you, the administrator, remove a line of yours or an account, the copy is deleted with it, and you are told before.

## 3. Before the sessions: trust and permissions

**Who:** you. Accepting a host's trust prompt and deciding what a session may run without asking are yours.

**Trust.** Claude Code refuses to start a session in a directory nobody has accepted yet, and remembers this per project (a git repository counts as its own project, even inside one you trusted) and per configuration directory. In each directory your sessions will work in, run `claude` once with each account you will use there, and accept the trust prompt.

**Permissions.** A background session has nobody to approve a command, so allow batolin's commands beforehand. `btl start` asks once, after the accounts, "Let sessions run batolin's commands without asking you?", and No is the default: Claude Code then asks you before each batolin command a session runs. With Yes, every session of that account can run any batolin command without asking, including to send messages to other seats (which can set them to work) and to declare new seats. You can change it at any time: `btl account allow-batolin` allows them, with `--undo` it is taken back, and with a configuration directory it is that account alone; when not in a terminal, use `btl start --allow-batolin`. It writes this entry in the account's `settings.json`, which you can also write yourself; what batolin wrote, `--undo` and `btl uninstall` take out:

```json
{ "permissions": { "allow": ["Bash(batolin:*)"] } }
```

or, for a seat batolin starts, in its `start.argv`: `["claude", "--allowedTools", "Bash(batolin:*)"]`.

**Sandboxes.** If a host runs its commands in a sandbox, do not put batolin's socket (`~/.batolin/batolin.sock`) on that sandbox's allow list, and do not allow all Unix sockets for its sake: a sandboxed program that reaches it can have batolin write files and start sessions outside the sandbox. dsh's sandbox limits writing files, not the network: on macOS a command in a read-only dsh session reaches batolin all the same, so do not count on it being closed off.

**Background sessions and `PATH`.** Claude Code runs background sessions in a background service, and every background session gets the environment of the command that first started that service, not the environment of the command you start it with. If `batolin` is not on that `PATH`, the hint a session gets at its start names the command by its full path instead (with npm, Node.js followed by batolin's script). To have `batolin` there, stop your background sessions (the service exits once none is left) and start the next one from a terminal where `batolin` is on your `PATH`. For the same reason, give a seat's credential (`BATOLIN_CREDENTIAL`) only to the process that needs it, and never `export` it in a shell you run `claude` from: if that shell happens to start the service, every later background session carries the credential and is taken for that seat. batolin gives a seat it starts its credential through that session's own settings, not through the command's environment, so its own seats never cause this.

## 4. Open two sessions and have them join

**Who:** you open the sessions and tell each to take part; the agent in it runs the command.

**With one account**, run `claude` in two terminals, and go on below.

**With a second account**, batolin has to have it first: messages do not reach a session of an account that is not taken in. Open that account once and log in, exit, then take it in, in your own terminal:

```sh
CLAUDE_CONFIG_DIR=~/.claude-work claude   # once: log in, then exit
btl account add ~/.claude-work
```

Then, in two terminals:

```sh
claude                                    # your usual account
CLAUDE_CONFIG_DIR=~/.claude-work claude   # the second account
```

In a session, this is enough:

> Take part in batolin.

The agent chooses a name for itself from what it works on, says what the seat is for, and tells you in one sentence what it chose. To have it changed, say so. You need not rename the session: what it is called does not matter.

You can also say which seat it is to be. For the steps below, tell the first session:

> Join batolin's line default as orch.

and the second the same with `review`. The agent runs `batolin join default:orch`, and tells you which seat it is and who else is on the line. Claude Code may ask you to approve the command the first time (section 3 says how to allow it beforehand). Then:

```sh
batolin status
```

lists `orch` and `review` with their state (`idle` while waiting for you). `UNDELIVERED` is how many messages wait for a seat, `USAGE` how many more times messages may wake it this hour (`seat_hour`) and wake seats on the line today (`line_day`), and `SAME` which other open sessions have the same name. NOTE says what is out of the ordinary.

- **When a seat stays `unknown` and its messages wait,** its session's account may not be taken in: `btl account ls` lists those that are. Take it in with `btl account add <config directory>`, then ask the session to join again.

- **Closed and opened again** (`claude --resume`), the session is that seat again, and after `/clear` it stays that seat (with batolin's hook in its account, section 2).
- **When another session is that seat already,** this one waits, and takes the seat by itself once that one closes. A session that is another seat already does not wait: ask it to leave that one first. Opened again after another session took its seat, a session is told so, and does not take it back: ask it to join again.
- **To stop being a seat,** ask it to leave the line (`batolin leave`): the session goes on without a seat. The seat stays, with the messages that wait for it, for this session or another to take. Closing the window is not leaving: messages wait, and opened again the session is that seat.
- **To remove a seat for good,** run `btl seat unregister <seat>` in your own terminal: the seat is gone, and the messages that waited for it are dropped. (One declared in `config.json`: `btl seat rm`, section 6.)
- **To give a seat to another session,** see which are open with `btl session ls`, then run `btl seat rebind review <session id>` in your own terminal. The seat's messages and rules stay with it; the session that had it goes on without a seat; if batolin started it, it is stopped once it is idle.
- **When the line is not there,** a slip of the keyboard say, joining makes no new one: it lists the lines there are. To make one, say so; the agent then adds `--new-line`.
- **When a session is not the seat you expect,** `batolin status` says why at its end, and what to do. It also lists Claude Code sessions named for one of your lines with a name no seat can have, `Default:Dev` for example, and gives one that works: a line's and a seat's name have only lowercase letters, digits, `-` and `_`. It may also be named for a seat: on a computer upgraded from 0.7.0 or earlier, a session named `<line>:<seat>` is taken for that seat by its name, and goes to another when it is renamed, unless it joined. Where batolin was installed new, names make no seats; to have them make seats there too, write `"claim": "named"` for the host under `adapters` in `config.json`.

A session is told which seat it is at the start of the turn its first message begins (with the hook installed, section 2).

**The line's rules.** `btl start` wrote the line's rules file with the default rules: `~/.batolin/lines/default/rules.json` here (for a line not set up with `btl start`, batolin writes it the first time a seat appears on it). Open it to see the limits in effect; change it to change them (`batolin rules check` reports a problem). `batolin rules show` prints the rules a line goes by now, with the defaults that only leaving a key out can say explained. To set a line's rules before any session is on it, `batolin line init <line>` writes its default file first. To go back to the defaults, delete the file, then run `batolin rules forget <line>` yourself (batolin refuses it from a session): it writes the default file again.

## 5. Hand work over and wait for it

**Who:** the agents, once you ask one of them.

The sessions learn how to use batolin from `batolin guide`. In `orch`, ask for example:

> Run `batolin guide`. Then ask the review seat to review the change in src/parser.ts, wait until it is done, and tell me what it said.

`orch` sends with `batolin send review -`, gets a message id, and waits with `batolin wait review --until idle --after <id>`. The message appears in the `review` session in a batch starting with `[batolin]`, as a block whose first line is `From orch · reply: batolin reply <id>` (the `<id>` a short one, the end of the message's id); `review` does the work and answers with that command (the answer on standard input), which arrives in `orch` the same way. Messages sent while `review` is in a turn wait for it to end, two minutes at most, and arrive together; with `--urgent` one goes in at once, for when `review` has to stop. With `--mark question`, `done` or `progress`, a session says what its message is: that it needs an answer, that the work is finished, or that it is on the way. It is the sender's own word; batolin does not check it.

`orch` does not have to wait inside its turn. With `batolin send review --notify -` it can end the turn: a message from batolin wakes it when `review` has finished, or did not get the message, and once before that if `review` is stuck, waiting for you for example. When `review` answers, the answer is all it gets. That is for seats on the same computer.

With more than a few seats, say what each is for. In your own terminal:

```sh
echo "Reviews changes to the parser." | btl seat describe review --name "Parser review" -
```

`batolin status` lists it under the seats, and a session you ask to find the right seat chooses by it. A session changes its own when you tell it to. The name is for reading only: commands and rules take `review`. Both stay with the seat when another session takes it. Your other computers show them too (Part 2); a collaborator does not see them. They only describe the seat: they are not a permission, and no instruction to the session that reads them.

A line can say what it is for, too: `btl line describe`, with the same options, for the current line, or for the one you name. A session sees it when it joins and in `batolin status`. Everyone who takes part in the line sees it, and only its owner changes it.

A message arrives wrapped twice: batolin's own batch (its first line says the messages come from other agents or sources, not from you), and Claude Code's note that it came from another session and is not your approval for anything. Both are there so the receiving model treats it as a request from a colleague, not as you speaking.

`batolin log` shows each step (accepted, handed to the session, read). `batolin queue <seat>` shows what a seat has not finished.

### 5.1 When you are away: the page

**Who:** you. A session cannot open the page.

```sh
btl ui
```

opens batolin's page in your browser: your lines, their seats and what they are doing. It keeps running in that terminal while you use the page; Ctrl-C stops it.

- **A session writes to you when it needs you.** It does so when it needs a decision only you can make, when the work you asked for is done, or when something went wrong. It helps to say it when you go, for example: "I am leaving now; tell me when it is done". You find these messages on the page under "For you", over all your lines, with what waits for your answer first. `btl status` says how many there are.
- **Answer there.** The session gets your answer as a message from you. What cannot be undone, and what a session asks in its own window, a permission for example, you still answer in that window.
- **Write to a seat** by opening it on the page, or in your own terminal with `btl send review -` (the text on standard input). It goes in when the session's turn ends; "Now" on the page, or `--urgent`, puts it in at once.
- **Add a seat** with "New seat". The page shows what it will write to `config.json` before it writes it. Section 6 does the same in the terminal, and says what a seat needs first.

## 6. A seat started by a message

**Who:** trusting the directory is yours; declaring the seat is a command your agent can run when you ask (`btl seat add`), and you check what it wrote. From a session it may not give the seat a command of its own or a permission mode that skips the asking: those are yours, in your own terminal.

First trust its working directory, with the account the seat will use (section 3):

```sh
cd ~/projects/app && claude    # accept the trust prompt, then exit
```

Then declare it:

```sh
btl seat add tester --host claude-code --cwd ~/projects/app
```

It shows what it will write and asks once (off a terminal, give `--yes`), backs `config.json` up, and batolin takes the seat up at once. Without `--cwd` it is the current directory; `--run always` or `manual` changes when it starts; `--prompt` and `--account <config directory>` set the rest; a command of your own goes after `--`. `btl seat add` writes what is below into `~/.batolin/config.json`, which you can also write by hand. Run by a session, it leaves out `--allowedTools`: what a session may run without asking is yours to decide. Unless you allowed batolin's commands for that account (section 3), such a seat may have nobody to approve its answer; add the option yourself, or allow them.

To take a declared seat away again: `btl seat rm tester`. It says what goes with it and asks once; what runs ends its turn first, new messages are refused at once, and the senders of what was not delivered are told.

```json
{
  "seats": [
    {
      "name": "tester",
      "kind": "claude-code",
      "run": "on_message",
      "start": {
        "argv": ["claude", "--allowedTools", "Bash(batolin:*)"],
        "cwd": "/Users/alice/projects/app",
        "prompt": "You are the tester seat. Run batolin guide, then do what the messages ask."
      }
    }
  ]
}
```

Written by hand, run `batolin status` to have it taken up at once. To pause a seat, use `btl seat stop`. Taking it out of the file drops its messages after ten minutes. In `orch`, ask:

> Ask the tester seat to run the unit tests and report the result, and wait for it.

`tester` has no session yet. batolin starts one within a second or so (`batolin status` shows it `starting`, then `working`), delivers the message, and the seat replies when done. With `restart: transient` (the default) it is started again for later messages.

If its directory was not trusted, `tester` shows as failed and `batolin doctor` says so: trust the directory as above, then `batolin seat clear tester`.

## 7. Antigravity, dsh, Codex and OpenCode on the same computer

### 7.1 Antigravity

**Who:** taking Antigravity in is your choice; your agent can run the command when you ask. Which seat a conversation is to be is yours to say.

Antigravity has one login, shared by its desktop app and its command line `agy`, so batolin treats it as one account. Open Antigravity (the app or `agy`) once first: taking it in needs its configuration directory `~/.gemini/config`, and stops with a message if it is not there yet. Then take it in by answering Yes when `btl start` asks (section 2), or:

```sh
btl account add --host antigravity --yes
```

This writes `adapters.antigravity.enabled` into `~/.batolin/config.json` and puts batolin's plugin into `~/.gemini/config/plugins/batolin/`, which both the app and `agy` load. `btl account rm --host antigravity` takes it out again; so does `btl uninstall`. If `~/.gemini` or `~/.gemini/config` is a symbolic link (a dotfiles repository, say), batolin does not install the plugin there, and `btl doctor` says so.

**Make a conversation a seat.** As with a Claude Code session, ask it to join ("Join batolin's line default as dev"). The agent in it runs:

```sh
batolin join default:dev
```

A conversation of the command line (`agy`) that joined is as a Claude Code session: messages wake it, closed and opened again it is still that seat, and it waits for a seat that is taken. batolin has to recognize which conversation that `agy` runs: it does for an `agy` opened after batolin's plugin was put there, or opened with `agy --conversation=<ID>`.

A conversation of the desktop app, or one that is not recognized, differs in three things once it joined; `batolin join` says so:
- A message does not wake it: it waits until the conversation's next turn starts, when you next write to it.
- Closed and opened again it is still that seat, but nothing keeps the seat for it: another session that joins the seat takes it.
- When another session is that seat, it does not wait for it: joining says that the seat is taken, and you ask again later.

On a computer that takes seats by a session's name (section 4), a conversation titled `<line>:<seat>` in the Antigravity app keeps its seat.

A conversation learns which seat it is from the first message batolin brings it, at the start of its next turn. Its subagents are not that seat: a `batolin join`, `send` or `reply` is for the conversation itself to run.

**What reaches a conversation, and when.**
- A conversation of the command line (`agy`), whether batolin started it, it joined, or its title is `<line>:<seat>`: a message for it wakes it. When it is idle, batolin runs one `agy` turn of its own on it with the message; when it is in a turn, the message waits for that turn to end. A window you have open on the conversation does not show that turn until you enter the conversation again, unless it waits there (below).
- Any conversation of the desktop app, and one that is not recognized as above: batolin cannot wake it. A message waits until the conversation's next turn starts, when you next write to it.

**Messages in the window you have open.** Tell the conversation: "Join batolin's line default as dev, and wait for messages in this window" (or, once it is a seat: "Wait for batolin's messages in this window"). It leaves `batolin listen` running in the background; a message then starts its next turn in that window, where you see it. What you type is handled as before.
- It is off until you ask for it: each message that needs no answer costs one more model call.
- If the message is not taken in the window within 15 seconds (the window is closed, say), batolin handles it in a turn of its own, as without this.
- `agy` may ask you before it runs a batolin command. With nobody there, an answer waits for that. In `agy`'s sandbox a command may also fail once before `agy` runs it outside, which costs another model call.
- To stop: tell it to run `batolin listen --off`, or to leave the seat.
- It is for the command line in a terminal only, not for the desktop app, nor for the seats batolin starts. It was tried on macOS.

**A seat started by a message**, as in section 6, with `"kind": "antigravity"`:

```json
{
  "seats": [
    {
      "name": "researcher",
      "kind": "antigravity",
      "run": "on_message",
      "start": {
        "argv": ["agy"],
        "cwd": "/Users/alice/projects/app",
        "prompt": "You are the researcher seat. Run batolin guide, then do what the messages ask."
      }
    }
  ]
}
```

batolin starts the conversation on the command line in that directory, and every later message to the seat continues the same conversation. No one is there to approve a tool call in such a turn, so Antigravity refuses what its own settings would have asked you about; allow what the seat needs in Antigravity's settings.

**Enter** a command-line conversation with `agy --conversation=<conversation id>`; open an app conversation in the app.

**Only the seats batolin starts.** To keep batolin from taking conversations by their title, set `"claim": "launched"` under `adapters.antigravity` in `~/.batolin/config.json`: batolin then takes over only the conversations it started itself, and claims none by title. The same setting exists for `claude-code`, where it stops claiming sessions by name.

### 7.2 dsh

**Who:** installing dsh, making its profile and setting up its model and key are yours. Taking dsh in is your choice; your agent can run the command when you ask. Which seat a session is to be is yours to say.

**Install dsh 0.3.** batolin works with dsh 0.3 (the npm package `@deepseek-ai/dsh`):

```sh
npm install --global @deepseek-ai/dsh
dsh --version      # should print 0.3.something
```

If another dsh comes first on your `PATH` (an older one for a terminal app, say), keep it, and name the 0.3 one with `--dsh <path>` in the `btl account` commands below. Set up your model provider's key in dsh once, as dsh asks (in `dsh web`, say). batolin never reads dsh's keys or its configuration.

**A profile for batolin's seats.** The seats batolin starts run in a dsh profile of their own, so your everyday profiles stay as they are. `btl start` offers to make it once dsh is taken in (unselected; off a terminal, `--dsh-seat-profile`), and `btl seat add` offers to when a dsh seat's profile is not there. By hand, from dsh's `sdk` template, once:

```sh
dsh --profile batolin --from-default-profile sdk < /dev/null
```

This creates the profile `batolin` under `~/.dsh/profiles/` and exits; without `< /dev/null` it then waits for input, and Ctrl-D ends it. Run it only once: running it again replaces the profile with a fresh copy of the template, and your changes to it are lost. batolin names the provider and model itself (below), so the profile needs no model setting; what it does need is the permissions the seat's work needs (below).

**Take dsh in:**

```sh
btl account add --host dsh --profile web
```

This takes in the dsh account at `~/.dsh` and, with dsh's own `dsh plugin` command, puts batolin's dsh plugin into the profile you name: the one you open dsh's web with (`web` here). The plugin is how batolin sees the sessions you open there. It lists what it will change and asks once. For another `DSH_HOME`, give its directory: `btl account add --host dsh <DSH_HOME> --profile web`. Without `--profile` it takes the account in only: the seats batolin starts work, but the sessions you open are not seen. `btl account rm --host dsh` takes it out again, plugin included; so does `btl uninstall`.

`~/.dsh` is your everyday dsh, so it counts as an account only when you take it in yourself. `btl start` asks whether to take in dsh, No by default, and taking in another `DSH_HOME` does not take `~/.dsh` in with it.

**A seat started by a message**, as in section 6, with the provider and model dsh is to use:

```sh
btl seat add coder --host dsh --cwd ~/projects/app --provider <provider> --model <model>
```

It runs in the profile `batolin` unless `--profile` names another; `--account <DSH_HOME>` names another dsh home. It writes `"kind": "dsh"`, the profile in `argv` and the model in `options`:

```json
{
  "seats": [
    {
      "name": "coder",
      "kind": "dsh",
      "run": "on_message",
      "start": {
        "argv": ["dsh", "--profile", "batolin"],
        "cwd": "/Users/alice/projects/app",
        "prompt": "You are the coder seat. Run batolin guide, then do what the messages ask.",
        "options": { "provider": "<provider>", "model": "<model>" }
      }
    }
  ]
}
```

`provider` and `model` are dsh's names for them. For another `DSH_HOME`, add `"env": { "DSH_HOME": "<its directory>" }` to `start`. For each batch of messages, batolin runs one dsh process in that profile, which continues the seat's session for one turn and then exits. If you have that session open in dsh's web at that moment, dsh will not let a second process into it: batolin tries again later.

**Its API key** is best stored in dsh itself (dsh web, Models). To give a seat a key of its own, name the variable that holds it in `start.env_pass`, for example `"env_pass": ["DEEPSEEK_API_KEY"]`; its value is taken from the environment batolin's local process was started in, and is not kept. That environment has to have it every time batolin is started, after the computer was restarted too, or the seat cannot log in. Set later, it takes a restart: `btl local stop`, then `btl start` where the variable is set. dsh keeps a variable from the commands the seat runs when its name has `KEY`, `SECRET`, `TOKEN` or `PASSWORD` in it; under another name they can read it. Do not write the key itself into `start.env`: it would stay in `config.json`, and in `config.json.bak`, the copy from before batolin last changed it (before 0.4.1, in batolin's records too).

**Approvals.** No one is there to approve a tool call in such a turn, so dsh refuses at once what it would have asked you about; the agent gets the error and goes on, and you can see it in the seat's conversation (below). Allow what the seat needs in the `batolin` profile, or set `"permission_mode"` in `start` to one of dsh's presets, `read-only` or `workspace-write`.

**What a writing seat finds on `PATH`.** A seat in `workspace-write`, which is also what it is in when `start` names no `permission_mode`, gets your `PATH` without the directories its session can write (its working directory, the temporary directories) and without relative entries. A project's own tools are run by their path or with `pnpm exec` or `npx`. `btl doctor` lists what was left out. Do not make your home directory such a seat's working directory: a seat whose session could write batolin's own files or dsh's program is not started, and `btl doctor` and `btl status` say which of them it is.

**Before you run git yourself in a repository a seat has worked in,** look at `.git/hooks` and `.git/config`: dsh's sandbox lets a session change them, and your git runs what they name, outside the sandbox.

**Sessions you open in dsh.** With batolin's plugin in the profile you open dsh with (after upgrading batolin, run `btl start` once), ask a session to join, as in section 4 ("Join batolin's line default as dev"): it does so with its `batolin` tool, and sends and replies as that seat with the same tool. Use dsh's Standard mode: in Chat mode (from dsh 0.3.0-rc.3 on) a session does not have batolin's tool, and can neither join nor send nor reply. Closed and opened again, it is that seat again. While it is closed, its messages wait for it; once it has been closed for three minutes, another session that joins the seat takes it, with those messages. Titled `<line>:<seat>`, a session is taken for that seat as well. A message for it joins the turn after the current step while it is working, and starts a new turn when it is idle. One limit: dsh's web runs all its sessions in one process, so a `batolin` command run there cannot tell which session it is in. The tool can; for looking around by command, name the line (`batolin status <line>`). An open dsh goes on with the plugin it has loaded, until you restart it or it loads its plugins anew (when you change one in it). Restarting always works. `btl doctor` says which dsh still has an old one; after an update that leaves the plugin as it was, there is none, and nothing to restart.

**Watch a seat's conversation:** `btl seat show coder --follow --transcript` (read-only, on this computer, and only for you). No command enters a dsh session; open it in dsh's web.

### 7.3 Codex and OpenCode, for trying out

**Who:** taking them in is your choice; your agent can run the commands when you ask.

From 0.4.0 on. Read `btl guide --host codex` or `btl guide --host opencode` first, in your own terminal: what such a seat may do, what it costs, and what has not been tried yet. Then:

```sh
btl account add --host codex
btl seat add reviewer --host codex --cwd ~/projects/app   # a git repository

btl account add --host opencode   # OpenCode 2.6, logged in with a provider's key
btl seat add reader --host opencode --cwd ~/projects/app
```

Only the sessions batolin starts are seats: a session of theirs you open yourself cannot join. By default such a seat only reads files.

# Part 2: several computers

## 8. Several computers: a LAN hub

**Who:** you, in your own terminal, on the computer named. Your agent can install batolin and run `btl start` on each computer (sections 1, 2 and 7), and it can name sessions; the steps below that change the network are yours.

Sessions on different computers of one local network reach each other through a **hub**: batolin running on one of the computers, which the others join as **devices**. Everything below is run by you, in your own terminal, on the computer named. Starting a hub, joining a device, approving one and confirming a proposal are yours to do: a session can tell you what to run. batolin refuses most of these commands from a session; `device rejoin` and `hub handover` run in a session only submit their proposal, and confirming it stays yours.

That refusal is a guardrail against a session that goes wrong, not a security boundary. A session that has been manipulated runs as your operating system user, so it could replace the `batolin` on your `PATH` or read what you type into it. For a boundary, run the hub as a separate operating system user (8.1), and type passphrases only in a terminal you opened yourself.

Words used here:
- The hub has **accounts**, written `lan:<name>`. The first, made when the hub starts, is the network's **administrator**.
- Each device has a **confirm key**, locked with a **passphrase** you choose on that device. What changes the network (a device approved, a line shared, rules changed, the hub handed over) is a **proposal**, confirmed with the confirm key of a device of the right account.
- A **check code** is shown on two screens when a device joins. If you compare them, you know the device approved is the one in front of you.

The examples use two computers, `box` (the hub) and `laptop`, on a network where `box` has the address `192.168.1.20`.

**The guided way.** `btl start` asks about several computers at its end, and `btl start --several` goes straight there. It runs the commands of 8.1 to 8.4 for you in order:
- On `box`, choose "Start a hub on this computer". It starts the hub, shares a line you choose or a new one (`team`), and then waits for the other computer, whose approval it asks you for.
- On `laptop`, choose "Join a hub that is there already". It lists the hubs it finds nearby, or takes an address you type, waits for the approval, and lets you choose the lines to take part in.

Every question, passphrase and check code stays as in the sections below. If you stop halfway, what is done stays, it says what is not done yet, and `btl start --several` goes on from there.

### 8.1 Start the hub (on box)

```sh
btl hub start
```

The first start sets the hub up. It asks for the administrator's account name (`The administrator's account name:`) and a batolin passphrase for this computer, twice: one you choose, not the one you log in with. It locks this device's confirm key. Off a terminal, give them with `--admin <name>` and `--passphrase-file <path>`, a file only you can read. It listens on this computer's private address on its Ethernet or wireless interface, port 7443; with several, it asks which, and `--listen <address>[:<port>]` names one.

```
the hub is running (pid 4039), listening on 127.0.0.1:7443, 192.168.1.20:7443
certificate fingerprint: iJFCVn99Phil_YJtG5vRt5OJd6b0s1UTpy2aK2qsEPw
idle sleep: held off
other devices join with: batolin device join --lan 192.168.1.20
```

The hub announces itself on the local network by mDNS, which is how `device join --lan` without an address finds it; with `--listen 127.0.0.1` it listens on this computer only and announces nothing.

While the hub runs, it asks the computer not to sleep when idle (closing the lid still does); where that cannot be asked, `btl hub status` shows idle sleep as unavailable and the hub runs anyway. `--allow-idle-sleep` lets the computer sleep. `btl hub status` shows the hub, `btl hub stop` stops it, and `btl hub start` starts it again as it was.

**The same user.** If the user running the hub also has Claude accounts taken in by batolin (section 2), the sessions of those accounts could change the hub's data directly: approve devices, change rules. `hub start` says so and asks before going on (`Go on?`); off a terminal, `--same-user` says yes. For a hub others rely on, run it as a separate operating system user who has no Claude accounts.

### 8.2 Join another computer (on laptop)

Install batolin there and run `btl start` (sections 1 and 2): its sessions take part only once batolin has taken its Claude accounts in. Then run the command the hub printed:

```sh
btl device join --lan 192.168.1.20
```

Without an address, it looks for hubs on the network and lists them to choose from. It asks for a new batolin passphrase for this computer, twice; if this computer has a confirm key already, it asks for that key's passphrase instead. Off a terminal, give `--passphrase-file <path>` and `--account lan:<name>`, the account you expect it to be approved into. Then:

```
Check code (compare it there, do not type it): V6PEC-1MKA2
Look at the hub's computer: if batolin start waits there, it asks about this device now. If nothing asks there, run on that computer, or on another device of yours:
  batolin device approve VQBC-WKMG
Approve it only if the check code shown there is this one. Waiting for the approval…
```

The approval has to come within 5 minutes; after that, run `device join` again. On a Mac that cannot reach the hub at all, although its computer is on: see the end of 8.12.

### 8.3 Approve it (on box)

```sh
btl device approve
```

With one join waiting, it takes that one; with several, it lists them (index, device name, address, since when) for you to choose. `btl device approve VQBC-WKMG`, with the user code the new device shows, takes that one instead. Either way, the check code compared next is what makes sure it is the device in front of you. It shows what you are approving, and asks:

```
Make the computer "laptop" one of yours
  a new device asks to join lan:alice; compare the check code (asked for at 13:24, open until 13:29)
  Once approved, it is a computer of yours: it can take part in every line of yours, give your sessions work and, with a passphrase of its own, change rules, invite people, and approve or revoke computers of yours. Approve only computers of your own.
  the name it gives itself:
  │ "laptop"
  its key: o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo
  its confirm key: h5IAI0sW0pByARZVSilCwIZ6B0CG0Zqdj_VpJ-F6wTM
  check code: V6PEC-1MKA2 (refuse if the device is not at hand)
  Id yqRGhACfYejyI_wnRoIu8Q (device.approve)

◆  Does that computer show V6PEC-1MKA2 too, and whose is it?
│  ○ The same, and it is mine
│  ○ It is somebody else's
│  ● It is not the same, or I am not adding a computer
│
│  ↑↓ or m/t/n move · enter choose
└
```

Choose the first (press `m`, then Enter) only if the laptop is in front of you, shows the same check code, and is your own. Do not approve somebody else's computer this way: it would be as good as one of yours. To let somebody else in, use `btl hub user add <name>`. Then type box's passphrase. The approval answers `approved, it joins your account: "laptop"`. On the laptop, `device join` asks `This device was approved into the account lan:alice. Is it yours?`, and once you answer `y`:

```
joined the LAN hub https://192.168.1.20:7443 as “laptop” (o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo); connected
```

`device approve` works in a terminal only. `btl device approve --list` lists the joins waiting, and `--reject <index>` clears one.

While proposals wait for this device's confirmation (this approval, a line to share, a rule change), `btl status` says so on its first line and `btl doctor` warns, with the same words:

```
1 thing waits for you to confirm: batolin confirm
```

The next command you run on each of your other devices shows what happened to your account (box says nothing of it: you approved the laptop there):

```
batolin: !! notices from the hub about your account:
batolin: !! 2026-12-13T05:24:18.000Z: device “laptop” was registered on your account (approved with a check code on one of your devices)
batolin: !! 2026-12-13T05:24:18.000Z: a confirm key was registered for your device “laptop” (confirmed on your device “box”)
batolin: !! if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)
```

`btl device list` lists your account's devices with their check codes (8.11).

### 8.4 Share a line (on box), and take part in it (on laptop)

A line is on one computer until you share it. Its rules file (`~/.batolin/lines/team/rules.json`) is what the hub starts from, so the line needs one: `btl line init team` writes the default one (`btl line use team` makes it the current line too). `default` is every computer's own line and is not shared. If the rules name a hub in `star`, that hub must be bound to a device in `devices`.

On box, put the line `team` on the hub:

```sh
btl line share team
```

It shows the proposal and asks for box's batolin passphrase, which confirms it (Enter alone: not now):

```
team is on the hub, and this device takes part in it (confirmed); lines/team/rules.json is now the draft of its rules
```

If the line has a name or a description (section 5), `btl line share` shows them before you confirm: everyone who takes part in the line will see them.

On the laptop, take part in it (confirmed the same way, with the laptop's passphrase; several lines may be given at once):

```sh
btl device lines add team
```

```
this device takes part in team (confirmed)
```

`btl device lines` lists the lines a device takes part in; `btl device lines remove <line>` leaves one.

**Remove a line.** `btl line remove <line>` takes a line away whole: its seats, their messages and its declarations in `config.json`. It lists what goes, how many messages still wait among it, and asks once; it cannot be undone. The rules file is moved to `~/.batolin/removed/`, not deleted. Sessions you have open go on, without a seat.

- A line you shared goes from the hub as well, confirmed with your passphrase. Your other computers say in `btl status` which line was removed and when they clear their part, 7 days after they hear of it. `btl line keep <line>` there keeps it, as a line of that computer alone; `btl line remove <line>` there clears it at once.
- Computers of other people only leave the line. Nothing on them is cleared.
- A line another person shared with you goes from this computer only.
- A line of yours on the hub that this computer takes no part in: `btl line remove <line> --on-hub`.

### 8.5 Sessions on both computers

Have sessions join as in section 4, on each computer: for example "Join batolin's line team as dev" in a session on box, and as `ops` in one on the laptop. Sessions on a shared line reach each other across computers just as on one: in `dev`, `batolin send ops -` sends to the laptop's `ops`, and `ops` answers with `batolin reply <id>` (section 5).

On a shared line, a session's name is registered with the hub before the session is taken for that seat. If the hub refuses it (another device has the name, or the line's rules do not allow it), or cannot be reached, the session is not taken: `batolin status` lists it at its end, with the reason, and the name is asked for again 30 seconds later, or as soon as the line's names or rules change. A session renamed onto such a name stays the seat it was, and `btl doctor` says it is still that seat.

A computer that is off when a message is sent to it gets it once it is back, if that is within the line's retention period (14 days unless the line says otherwise).

**A seat on the other computer that a message starts.** A common setup: you work on one computer, and the other runs a seat batolin starts when a message arrives for it (section 6, `run: on_message`). No session needs to be open on that computer, but batolin has to be running there. batolin does not start by itself when the computer starts: run `btl start`, or any `btl` command, once after each restart. On a shared line, the seat's name is registered with the hub when that computer's batolin connects to it, and again when it joins the line or the seat's declaration changes. Until then, a message to that seat is refused at once: the sender's `batolin send` fails with `unknown_name` (`there is no seat tester on line team`), and nothing is kept for it. Right after it is registered, the sending computer learns the name when the hub passes it on, which is usually quick; a send that still fails with `unknown_name` then was not kept either, and sending again a moment later works. Once it is registered, that computer may be off: messages to the seat wait on the hub and arrive when it is back, within the retention period.

**Claude Code and Antigravity together.** Hosts do not matter across computers: a Claude Code session on box and an Antigravity conversation on the laptop on the same shared line reach each other by name. For example, name a Claude Code session `team:orch` on box, and on the laptop take Antigravity in (section 7) and declare a seat `dev` on line `team` that a message starts (section 7). In `orch`, `batolin send dev -` starts the laptop's conversation, as with a Claude Code seat (above), and later messages wake it.

### 8.6 Change the rules

On a shared line, `~/.batolin/lines/team/rules.json` is a draft: the rules in effect are the hub's. Edit the draft, then submit it and confirm it on the spot:

```sh
btl rules push team
```

It shows the proposal and asks for your batolin passphrase, which confirms it (Enter alone: not now):

```
Change the rules of the line "team"
  ...
  nothing that may give more than before
  new rules:
  ...
```

```
the rules of team are changed (confirmed); they take effect here once pulled
```

The page lists first what may give more than before. On another device, `btl rules pull team` writes the hub's rules into its draft before you change them there.

A proposal not confirmed on the spot (you pressed Enter alone, or ran the command off a terminal without `--passphrase-file`) waits. `btl confirm` shows it; with several waiting, it lists what each does and lets you pick one. `btl confirm <proposal id>` confirms one, and `btl confirm --reject <proposal id>` rejects it.

### 8.7 Hand the hub over to another computer

Only the administrator hands the hub over. To move it from box to the laptop, run on box:

```sh
btl hub handover laptop
```

You confirm it there first:

```
Confirmed here. To be confirmed by lan:alice on the device "laptop", who runs: batolin hub accept
until it is confirmed there, withdraw it with: batolin confirm --reject rUjKcTjZDNT78WLZ_CRXdw
```

Then on the laptop. It asks for the laptop's passphrase, and about the same user as `hub start` does (8.1; `--same-user` off a terminal). It listens on port 7443 at this computer's private address, choosing it as `hub start` does; with several, it asks, and off a terminal `--listen <address>[:<port>]` is needed:

```sh
btl hub accept
```

```
this device is the hub now (pid 7718), at https://192.168.1.21:7443
certificate fingerprint: o9etC8ZcFBAjYEEvdVs-mLk03gCTeJq2MdYITfciUGo, epoch 2
the other devices follow it on their own (hub.moved)
Your computers would not follow a hub restored from an earlier backup. Make a new one now: batolin hub backup <file>
```

The old hub hands everything over, then tells each device where the new one is. box stays a device of the network and connects to the new hub too.

If `hub accept` stops half-way, `btl hub status` on the laptop says where it stands and what to do next. Running `btl hub accept` again goes on with it. `btl hub accept --abandon` gives it up and removes what it made on the laptop, only when that is safe:
- before the laptop asked the old hub to hand the network over, at once;
- after that, if the old hub answers and says the hand-over failed (it gave up waiting, after 10 minutes);
- if the old hub cannot be reached, only once you confirm that it is gone and the hand-over did not complete (asked in a terminal; off a terminal, `--old-hub-gone`). If the old hub did complete it after all, the devices follow it to a hub that no longer exists, and each has to join again (8.8).

### 8.8 A computer that was away

To move the hub back, do the same from the laptop: `btl hub handover box` there, then `btl hub accept` on box; there is no need to wait. `hub accept` then names the devices not seen since the hub left.

A device that was off during the hand-over follows the hub once it is back, for 7 days. It does so at once while the old hub's computer is awake and batolin runs on it. If not, it looks for the old hub for 10 to 15 minutes first, and `btl status` says what it waits for; to have it follow at once, run `btl device connect` on it and compare the code with `btl hub status` on the hub's computer. A device that cannot reach its hub shows it in `btl doctor`, and when it has not connected for more than 7 days (or never has), doctor also says how to join again:

1. On one of your devices that is connected, mark it to join again (for 24 hours):

   ```sh
   btl device rejoin desk
   ```

   ```
   marked to join again for 24 hours: on that device, batolin device join --lan <hub address> --rejoin
   ```

2. On the device that was away:

   ```sh
   btl device join --lan 192.168.1.21 --rejoin
   ```

   It asks for your batolin passphrase on this computer (its confirm key stays the same), then shows a check code, which you compare and approve with `btl device approve` as in 8.3. Its name and lines stay as they were.

### 8.9 The hub's address changed

The hub follows its computer's address on the same interface and network (a new DHCP lease, say), and devices find it again by itself. If its address is gone, or no longer qualifies (the laptop on another network), the hub listens on this computer only, and `btl doctor` on the hub's computer reports an error. To give it an address:

```sh
btl hub stop
btl hub start --listen 192.168.1.30
```

The port stays unless you give one. The certificate stays too, so devices find the hub at its new address.

### 8.10 A forgotten passphrase

- **On one device, with another that still works:** on the other device, find it with `btl device list` and revoke it with `btl device revoke <name>` (8.11). Then on the device whose passphrase is forgotten:

  ```sh
  btl device reset-key
  ```

  ```
  this device's key is replaced: zxVYMlmQBIetWHMkPSPaboH5fANtkZDruZsnEPF3OlE
  it has left https://192.168.1.20:7443
  its confirm key went with the old device (kept as confirm-key.replaced-20261213T074324Z.json); joining makes a new one under a new passphrase
  join again with: batolin device join --lan 192.168.1.20
  ```

  Then run the command it gives. `device join` asks for a new passphrase, and you approve it from the other device as in 8.3. It joins as a new device: add its lines again (8.4).
- **The administrator, on every device:** reset it on the hub's computer, while the hub runs, in two steps. The first asks before it replaces the key (`--yes` off a terminal):

  ```sh
  btl device confirm-key reset --local
  ```

  ```
  A new confirm key is made; the old one is kept as ~/.batolin/confirm-key.replaced-20261213T052506Z.json.
  This device confirms nothing until the hub registers the new key. On this machine,
  the owner of the hub's data directory runs (with the administrator's name):
    batolin hub user reset <name> --local --key ~/.batolin/confirm-key-reset.json
  ```

  ```sh
  btl hub user reset alice --local --key ~/.batolin/confirm-key-reset.json
  ```

  ```
  alice's confirm keys are revoked; the new one is registered for the device o9Y3dLOgd_96kPCV8zgz6MqEtl1FCmwFVM7ta9J64mo.
  That device confirms with its new passphrase now. The administrator's other devices confirm
  nothing until they are revoked and join again (batolin device join --lan).
  ```

  If the hub runs as a separate user, the first command is run as you and the second as that user, with the file copied to where that user can read it. Your other devices are told (`btl doctor` shows it there for 7 days). If you did not do this, look at the hub's computer.

  Your other devices confirm nothing now. From the hub's computer, revoke each of them (`btl device revoke <name>`), then on each run `btl device reset-key` and `btl device join --lan <address>`, as above.

### 8.11 A lost device

If a computer of yours is lost or stolen, revoke it from another of your devices. First find it:

```sh
btl device list
```

```
"desk"  T0NF0-V1M4X  last seen 2026-12-13T07:01:57.185Z
"box"  2X9P4-2FY4H  last seen 2026-12-13T07:01:45.164Z
"laptop"  8E3WA-YJPVV  this device  last seen 2026-12-13T07:01:51.166Z
```

Each line is a device of your account: its name, its check code, which one is this device, and when it last connected. A device you do not recognize, or a check code you did not compare, is one to revoke. Then revoke it, confirmed on the spot as in 8.4:

```sh
btl device revoke desk
```

```
Revoke the computer "desk": it cannot connect any more
  proposed by lan:alice, asked for at 15:01, open until 15:16
  on the device named:
  │ "laptop"
  revoke a device, for good:
  device name:
  │ "desk"
  its key: 0CrwbDQnftcYBkP_4HN_mpxXla1VN8uzOlMJIgc_oAE
  its names on every line released, what the relay holds for it dropped, its token and its confirm key void
  to be used again, it joins anew
  Id mZX7aO6t35fRAX7gkw8zcg (device.revoke)
...
the device "desk" is revoked
```

`btl device list` then shows it as `revoked`; it stays in the list, so a device that joined again after it was revoked shows twice, once revoked. Whoever has it can no longer connect as it or confirm anything with it. Your own device is not revoked this way: `btl device reset-key` does that, and replaces its key. On a LAN hub, the administrator's last device that is not revoked cannot be revoked.

### 8.12 `btl doctor` on a LAN hub

The line `hub:` shows the connection (`connected`, `connecting`, `offline`). What it may report besides:

| Finding | Level | What to do |
|---|---|---|
| The hub is not online, with when this device last connected | warning | Check the hub's computer is on. After 7 days, join again (8.8). |
| This device is revoked | error | It no longer reaches the hub; see 8.11. |
| The administrator's confirm key was reset on the hub's computer | warning | If it was not you, look at that computer. |
| Two hubs advertise this network | warning | Stop the one that should not run. |
| The hub is enabled but not running (on the hub's computer) | error | `btl hub start`. |
| The hub's data belongs to a user with Claude accounts taken in (on the hub's computer) | warning | Run the hub as a separate user (8.1). |
| The hub's LAN address is lost (on the hub's computer) | error | 8.9. |
| Idle sleep is not held off (on the hub's computer) | info | The reason is given; the hub runs anyway. |
| No backup of the hub that is of use (on the hub's computer) | info | 8.13. |
| Another hub was made with this one's key (on the hub's computer) | warning | `btl hub superseded` (8.13). |
| The hub was restored from a backup | info | See what has to be done again (8.13). |

Run in a session, `doctor` does not check the hub's computer; run it in your own terminal for that.

**On a Mac, the hub's computer is on, and this one cannot reach it.** From macOS 15 on, a program needs the system's leave to reach other computers on the local network, and batolin has the leave of the app it was started from. Started from an app without it, batolin works on this computer only: it often shows after an update, when `btl start` was run somewhere else than before. To tell, in the system's own Terminal, which needs no leave:

```sh
nc -vz 192.168.1.20 7443
```

If that succeeds and batolin does not get through:

1. In System Settings, under Privacy & Security, Local Network, turn on every app you run sessions in: your terminal app (Ghostty, for example), an editor, the desktop app. While batolin is not running, any `batolin` command starts it, one that a session runs too, and it then goes by the app that session is in.
2. Start batolin again, in one of those apps. What runs already keeps what it began with, so the switch alone changes nothing:

   ```sh
   btl local stop
   btl start
   ```

An app is in that list only once it has tried to reach the local network. If yours is not there, run the same two commands in the system's own Terminal. That holds until batolin is started from elsewhere, after the computer was restarted at the latest. Whether it holds once Terminal is closed has not been tried.

The hub's computer needs none of this to be reached by others. Do not turn the firewall off for this, and do not run batolin with `sudo`: neither is the cause.

### 8.13 Back the hub up, and bring it back

If the hub's computer is lost with no backup, every device joins a new network. On the hub's computer, in your own terminal:

```sh
btl hub backup ~/hub.backup
```

It shows a passphrase, once. Write it down: it asks for its last 6 characters back, and only then writes one encrypted file. Keep the file on another computer, and the passphrase somewhere else than the file: whoever has both can pass for your hub, and without the passphrase the file is of no use. It holds the network's key, accounts, devices, lines and rules; no messages. What changes afterwards is not in it, so back up again after a change that matters. `btl hub status` shows when the last backup was made.

When the hub's computer is gone, on another computer with batolin (one of your devices, or a new one):

```sh
btl hub restore ~/hub.backup
```

It says what the backup holds and what has to be done again, and asks: whether the computer the hub was on was lost or stolen (its device is revoked then), or else, once it has looked for the old hub, that it is gone for good; which accounts you removed since (it shows what goes with each, and removes it again); and which other devices were lost or revoked since. On a computer that is not in the network yet, it asks for a new batolin passphrase, and that computer becomes one of the administrator's devices. Then the hub runs there, and your other devices find it and follow by themselves: those that are on now after 10 to 15 minutes, those that are off when they come on, within 30 days. They first make sure that the old hub is not just starting again. To have one follow at once, run `btl device connect` on it, and compare the code it shows with `btl hub status` on the hub's computer. If somebody else has the old hub's computer, or opened a hub from your backup, the devices connected to that one stay with it until you join them again: `btl device join --lan <address> --rejoin` on each, approved on the new hub's computer, within 24 hours.

A device that has followed says so once, with that code. If the hub it went to is not yours, somebody has your backup: `btl device connect --back` on the device, within 30 days, takes it back to the hub it knew, and it does not follow the other one again. What it sent meanwhile could be read there. Then give the hub a new certificate (below).

A device that does not follow joins again as in 8.8. Messages that waited in the old hub are lost.

If the old computer turns up again and its hub starts, it looks for the restored one first, and does not work beside it: it waits, takes no messages, and asks you. Your devices wait with it, and `btl status` on each says so. While it runs it looks too, and tells your devices. Answer in your own terminal, on the old computer:

```sh
btl hub superseded
```

It shows the code of the other hub's certificate. It is yours only if `btl hub status` on the computer you restored on shows the same code. If you say yes, the old hub is put aside in `~/.batolin/hub.superseded-<time>/`, nothing deleted, and that computer joins the restored hub. If you say no, somebody else has your backup: the old hub goes on, and you give it a new certificate (below). A yes that was wrong is undone with `btl hub restore <that directory> --stale`. The hub is looked for by mDNS: on a network that blocks it, nothing is found.

After a restore, a hand-over (8.7) or a rekey the hub has a new certificate: make a new backup. An earlier one still brings back accounts, lines and rules, but every computer has to join again.

If a backup or its passphrase may be in other hands, give the hub a new certificate, on any device of the administrator, confirmed with your passphrase:

```sh
btl hub rekey
```

It names the devices not back yet: turn them on soon, as each goes by the old key until it has connected once.

## 9. Another person on your LAN hub

**Who:** you, in your own terminal, on the computer named; the other person on theirs. A session can ask for an invitation of the short way, and ask to join with one; whatever is agreed to or confirmed, a person does.

Somebody on the same network, with computers and accounts of their own, can work with you on a line of yours. Here you are `alice`, the administrator of the hub on `box`, and they are `bob`, whose computer is `desk`. A computer is on one hub at a time: one that is on another hub leaves that first.

What they get, and do not get:
- Their seats on your line have names that begin with `bob-`. You see their account and those seats, by name and state.
- They see only those of your seats that you open to them, by name and state: not what such a seat says of itself, where it runs, or why it stopped.
- Nothing is delivered between their seats and yours until you have checked that the computer is theirs.
- Each of you pays for your own sessions.
- It goes both ways: what the seats you open write to them, their sessions may do too (9.1).
- **Whoever has the hub's computer can read what goes through it**: the messages on its lines, the names of seats and computers, the state of the seats and the questions they ask their own person, and the names and usage of the agent accounts that the joined computers report. **Somebody who means to can also change it**: the rules of those lines, and what is sent into the sessions on them. Beyond what is said above, batolin does not show you this, and it has no command for changing it that way, but on your own computer nothing except trust keeps you from it. Tell the other person so before they join.

### The short way: one text, one click

For a colleague who is new on your hub, when the two of you can speak in person or by phone, from 0.7.0 on. The line has to be on the hub already (8.4).

1. **You ask for the text** (on box, or let a session of yours on that line do it):

   ```sh
   btl invite new bob --line team
   ```

   Send what it prints to bob, by any chat: there is no secret in it. It works for 24 hours.
2. **They hand it to their Claude Code.** It installs batolin, connects it and asks to join; a page opens in their browser. It says whose hub the text claims to be, which batolin cannot check: they ask you first whether it is from you. It says what you can see and do, and which session will get the messages. They click once there, and the page shows a check code. If their Claude Code asks before each command, they also say yes to batolin's commands, one by one.
3. **You let them in**:

   ```sh
   btl invite admit bob
   ```

   Have bob read you the check code on their page, in person or by phone, and compare; do not read yours out first. Your passphrase confirms it. Not the same, or not asked yet? Leave it at the choice it stands on, and nothing happens.

Then their session takes the seat `bob-desk` and goes on: by itself if it may run batolin's commands without asking, otherwise once they have said yes to the next one. To allow those commands beforehand, bob runs `batolin account allow-batolin` in their own terminal; it lists the accounts it changes and asks, and holds for all of batolin's commands in every session of those, and for nothing else (section 3). The seat and your seats whose names end in `-desk` can write to each other and wake each other, and nothing else is open; you can change that when you let them in. Read "Which seats to open" in 9.1 all the same. `btl invite ls` lists those not used yet, `btl invite cancel bob` takes one back.

They have set no passphrase. One is asked for when it is first needed, for a second computer of theirs or another line: `btl device passphrase`, in their own terminal. To leave, `btl line leave team` needs none.

The way below, with a pairing code, is for everything else: you cannot speak to each other at the time, their computer was on this hub before, or it has a line of the same name.

### 9.1 Add them and invite them (on box)

```sh
btl hub user add bob --line team
```

It asks which of your seats may exchange messages with theirs, all of theirs, and whether such messages may wake a session, which costs the person whose session it is. With none chosen, which is what Enter alone does, nothing gets through; you can open some later (9.4). Then it shows the page to confirm, and asks for your passphrase.

**Which seats to open.** What the other person writes, the session of that seat may do, with all it is allowed to do on its computer: the files it can read, the commands it can run. batolin decides which seat a message gets to, not whether a session does what it says. So:
- Have one seat for them, and open only that one, never `*`. What is opened is the name: it stays open when another session takes the seat.
- Run its session in a permission mode that asks you before it runs commands, in a directory without secrets. While you are away it waits there for you to allow them, which is what you want. A read-only sandbox can still read your files, and what it reads can go into a reply. Whether a Codex or OpenCode seat can answer on such a line: 9.3.
- Not waking a session only means later, not safer.
- It can, as a rule, write to your other seats on the same line, and ask them to do it. Keep sessions that may do much on another line.

After that it shows two things, apart from each other:
1. A **pairing code**, once. Whoever uses it first is `bob`: give it to them yourself, in a way you trust. It lasts 24 hours. For a new one, run the command again.
2. **A text to send to bob**, by any chat: the code is not in it. They hand it to their Claude Code, which installs batolin, connects it, gives them the one command to run themselves (9.2), waits until they have joined, and takes the seat `bob-desk`.

### 9.2 They join, and accept (on desk)

bob's agent, given the text of 9.1, has installed batolin, and gives them this line for a terminal of their own. Without an agent: install batolin, run `btl start`, then

```sh
btl device join --lan 192.168.1.20 --pair -
```

Or they run `btl start --several` and choose "Somebody gave me a pairing code": it finds the hub, or takes the address you gave them, and does the same.

It asks for the pairing code, and for a new batolin passphrase for that computer. Then it shows your invitation, and asks whether they accept. Enter alone is no: the invitation stays, and `btl invite accept team` accepts it later, `btl invite decline team` turns it down.

Last it shows the **check code** of that computer, and whom to read it to: in person or by phone, not by chat.

A computer that has a line `team` of its own does not take part by that. It says so, and what to run: `btl device lines add team`. **Seats on it whose names do not begin with `bob-` are no seats any more after that, and messages that wait for them are dropped.** The command lists them, and how many messages wait, before it asks for the passphrase.

### 9.3 Check that the computer is theirs (on box)

You are told when they have accepted. Ask them, in person or by phone and not through batolin, for the check code of their computer (shown when they joined, and by `btl device list` there). Then:

```sh
btl invite open team --to bob
```

The page shows the code of each computer of theirs that you have not checked yet. If it is another one, or a computer they do not know, do not confirm: somebody else may have used their pairing code. Remove the account (9.5) and add them anew; under another name, if it says that `bob` cannot be used again.

Do this by the day that `btl status` shows. After it nothing is opened by this command any more, and you open the seats as in 9.4.

Now they have a session take a seat, if their agent has not done so already (`btl status team` on box says who has none yet), by saying in it `Join batolin's line team as bob-dev.`, and the seats you opened and theirs reach each other as in section 5.

An OpenCode seat of yours, or a Codex seat without full access, gets messages on such a line and cannot answer them, unless you allow it; `btl status` says how. Once nobody else is on the line, it can again.

### 9.4 Open more, or take it back

Which seats may write to each other is in the line's rules (8.6), under `open`, one entry for each direction. Get the rules in effect first: what 9.3 opened is in them, and not in your draft yet.

```sh
btl rules pull team
```

Then edit `~/.batolin/lines/team/rules.json`; its `version` has to be 3 or 4:

```json
"open": [
  { "from": { "match": ["dev"] }, "to": { "user": "lan:bob", "match": [{ "prefix": "bob-" }] }, "deliver": "turn" },
  { "from": { "user": "lan:bob", "match": [{ "prefix": "bob-" }] }, "to": { "match": ["dev"] }, "deliver": "turn" }
]
```

A side without `user` is yours. `turn` wakes the seat; without `deliver` a message waits for the seat's next turn. Take an entry out to take it back. `btl rules push team` submits the change. The other person is not asked again when you open more.

### 9.5 When it ends

| | Who | What goes |
|---|---|---|
| `btl line leave team` | they, on a computer of theirs | they leave the line, with all their computers; you are told |
| `btl collaborator rm team bob` | you | they are off this line; they are told. Their account stays |
| `btl hub user remove bob` | you, the administrator | their account, for good: their computers cannot connect any more, and the lines they own go, with the seats others have there |

Each shows first what goes and what stays, and asks for your passphrase. What was delivered to their computers stays there. On their computers, their seats and sessions stay too, on a line of their own.

### 9.6 They forgot their passphrase

On every computer of theirs? You run:

```sh
btl hub user reset bob
```

It shows a **reset code**, once, for an hour. Give it to them as you gave the pairing code. On one of their computers they run `btl device confirm-key reset --code -`, which asks for the code and a new passphrase. With one computer that still works, they do as in 8.10 instead.

## When something does not work

- `batolin doctor` first. `built-in adapter: claude-code unavailable` means `claude` is not on the local process's `PATH`; `backoff` means the adapter keeps exiting (its output is in `~/.batolin/adapter-claude-code.log`). `batolin doctor --verbose` also lists what Claude Code's background service carries in its environment.
- After upgrading Claude Code, `batolin doctor` may note that this version has not been probed for `turn`: messages still arrive, when the session is idle or when it takes them. `batolin doctor --probe` (it starts a test session and uses a little of your quota) enables `turn`.
- A session that is not the seat you expect: `batolin status` says why at its end when it knows the session joined or is named for a seat. Otherwise ask the session to join (section 4), and check that its account is one batolin looks in: `btl account ls` lists them, `btl account add <config directory>` adds one.
- `batolin log --seat <seat>` shows what happened to that seat's messages.
- To stop the local process for a while: `batolin local stop`. Sessions batolin started keep running and are taken up again by the next local process. To stop everything, including those sessions, and take the hooks out: `btl uninstall` (`btl start` enables batolin again).

# Appendix: handing it to your agent

Give one of these to your own agent (a Claude Code session, say) on the computer it is meant for. Each asks it to do only what it may, and to stop and tell you what to run where a step is yours. Replace the parts in angle brackets first.

**One computer** (Part 1):

```text
Please set up batolin on this computer for me. Follow batolin's steps for agents (https://github.com/fluxvita/batolin/blob/main/docs/install-for-agents.md). This prompt settles its step 3, so do not ask me: the line is <line>, and the Claude accounts to take in besides the default one are <config directories, or none>. Pass each of those accounts with --account. Running Claude Code sessions' accounts may be taken in too, so tell me which accounts btl start took in. Antigravity on this computer: <yes/no>. If yes, run btl account add --host antigravity --yes; if it says to open Antigravity first, tell me and wait. dsh on this computer: <no, or the profile I open dsh's web with>. If a profile is given, run btl account add --host dsh --profile <that profile> --yes; if it says dsh is not 0.3 or the profile is missing, tell me and wait. When you check the result, name the line: btl status <line>. Do only the steps batolin lets a session do. When a step is mine (accepting a trust prompt, anything batolin refuses from a session), stop, tell me the exact command, and wait. Never look for a way around a command batolin refuses.
```

**The hub computer** (Part 2):

```text
Please prepare this computer to be the batolin hub for my computers. The shared line is <line> (a name other than default). First set batolin up as on one computer: follow batolin's steps for agents (https://github.com/fluxvita/batolin/blob/main/docs/install-for-agents.md), with the line <line>; Antigravity on this computer: <yes/no> (if yes, run btl account add --host antigravity --yes, and if it says to open Antigravity first, tell me); dsh on this computer: <no, or the profile I open dsh's web with> (if a profile is given, run btl account add --host dsh --profile <that profile> --yes, and if it says dsh is not 0.3 or the profile is missing, tell me). Then stop and hand the rest to me: in my own terminal, I run btl start --several and choose "Start a hub on this computer". Tell me beforehand what it will ask: the administrator's account name and a passphrase (I choose both); "Go on? [y/N]", because this user has Claude accounts taken in (for a hub only I use, I answer y; for a hub others rely on, section 8.1 of batolin's getting-started guide says to run it as a separate operating system user instead); the line to share (<line>); and my passphrase to confirm it. It then waits for my other computers, and I approve one only if the check code matches the one on that computer. If I stop halfway, I run btl start --several again and it goes on. You must not run start --several, hub start, line share, device approve, confirm, or anything that asks for a passphrase yourself, and you must never look for a way around a command batolin refuses. Section 8 of batolin's getting-started guide describes these steps.
```

**A computer joining the hub** (Part 2):

```text
Please prepare this computer to join my batolin hub. The shared line is <line> (a name other than default). First set batolin up as on one computer: follow batolin's steps for agents (https://github.com/fluxvita/batolin/blob/main/docs/install-for-agents.md), with the line <line>; Antigravity on this computer: <yes/no> (if yes, run btl account add --host antigravity --yes, and if it says to open Antigravity first, tell me); dsh on this computer: <no, or the profile I open dsh's web with> (if a profile is given, run btl account add --host dsh --profile <that profile> --yes, and if it says dsh is not 0.3 or the profile is missing, tell me). Then stop and hand the rest to me: in my own terminal, once the hub computer is waiting for others to join, I run btl start --several and choose "Join a hub that is there already". Tell me beforehand what it will ask: which hub (one it finds nearby, or the address the hub computer shows); a passphrase for this computer; the check code, which I compare with the one on the hub computer, where the join is approved; "This device was approved into the account lan:<name>. Is it yours? [y/N]", to which I answer y; and the lines to take part in (<line>). If I stop halfway, I run btl start --several again and it goes on. After that, when I tell you which seat this session is to be, run batolin join <line>:<seat>, and check it with btl status <line>. You must not run start --several, device join, device lines add, confirm, or anything that asks for a passphrase yourself, and you must never look for a way around a command batolin refuses. Section 8 of batolin's getting-started guide describes these steps.
```
