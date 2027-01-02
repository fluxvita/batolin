// The words of `batolin doctor`: what it says of itself, and of each thing it finds. What others say
// too (a seat that could not be started, one that cannot answer, …) is in their own catalogues.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  // The page as a whole.
  no_arguments: "takes no arguments",
  with_probe: "--yes, --cwd and --timeout go with --probe",
  checking: "Checking how batolin stands on this computer",
  data_dir: "data directory: {dir} (checks passed)",
  local_process: "local process: pid {pid}, version {version}, started {time}",
  command_line: "command line: version {version}",
  hub_is: "hub: {state}",
  cloud_is: "cloud: {state}",
  state_connecting: "connecting",
  state_connected: "connected",
  state_offline: "offline",
  state_replaced: "replaced",
  state_revoked: "revoked",
  state_reregister_required: "reregister_required",
  state_not_admitted: "not_admitted",
  state_unusable: "unusable",
  builtin_running: "running",
  builtin_starting: "starting",
  builtin_backoff: "backoff",
  builtin_unavailable: "unavailable",
  builtin_disabled: "disabled",
  builtin_stopping: "stopping",
  builtin_waiting_external: "waiting_external",
  state_at: "{state} ({origin})",
  not_joined: "not joined",
  cloud_unknown: "unknown (local process too old)",
  rules_ok: "rules and config.json: ok",
  rules_problems: "rules and config.json: problems",
  rules_drafts: "rules and config.json: a draft is not as the rules in effect",
  draft_differs:
    "differs from {upstream}'s rules of line {line} in {keys}. Those of {upstream} are in effect; this file is only a draft",
  draft_behind:
    "differs from {upstream}'s rules of line {line} in {keys}. Those of {upstream} are in effect; this file is only a draft. It was not made from the rules there now, so it cannot be pushed: pull first, then make your changes again",
  draft_push: "To put a draft there: batolin rules push <line>",
  draft_pull:
    "To have {upstream}'s here instead: batolin rules pull <line>. The draft is kept as rules.json.bak, in place of an earlier one",
  builtin_is: "built-in adapter: {host} {state}",
  builtin_pid: "built-in adapter: {host} {state} (pid {pid})",
  adapters_none: "adapters: none online",
  adapters_online: "adapters: {n} online",
  adapter: "  {adapter}, online since {time}",
  adapter_builtin: "  {adapter} (built in), online since {time}",
  note: "note: {text}",
  error: "error: {text}",
  warning: "warning: {text}",
  info: "info: {text}",
  n_errors: { one: "{n} error", other: "{n} errors" },
  n_warnings: { one: "{n} warning", other: "{n} warnings" },
  counts: "{errors}, {warnings}, {n} info",

  // The local process and the adapters.
  disabled:
    "batolin is disabled (batolin uninstall left it so): nothing starts the local process by itself, and hooks keep quiet; batolin start enables it again",
  language_env:
    "the language batolin speaks to you: BATOLIN_LANG is neither zh nor en; it is passed over. Choose one with batolin language zh, en or system",
  language_unreadable:
    "the language batolin speaks to you: language.json cannot be read; it is passed over. Choose one with batolin language zh, en or system",
  language_none:
    "the language batolin speaks to you: language.json says none of zh, en, system; it is passed over. Choose one with batolin language zh, en or system",
  version_differs:
    "the local process runs version {was}, this command line is {version}: run batolin local stop, and the next command starts it with the installed version",
  no_adapter:
    "no {host} adapter is online: the seats declared with kind {host} will not be started",
  builtin_down:
    "the built-in {host} adapter is not running: {why}; to use an external adapter instead, set adapters.{host}.builtin to false in config.json",
  builtin_gone:
    "{path}, which batolin recorded for its host, is not there any more, and no other was found: batolin start looks for it again",
  builtin_not_on_path: "its host's command is not on PATH",
  builtin_exited: "it exited ({code}) and is started again at {time}",
  unlisted: "the {host} adapter cannot list the sessions in {env}: sessions there are not visible",
  default_env: "the default environment",
  cleared_builtin:
    "{name} is in batolin's built-in list of {host} session variables, but the {other} adapter selects the account by it: it is cleared from every instance",
  cleared:
    "the {host} adapter declared {name} session-only, but the {other} adapter selects the account by it: it is cleared from every instance",
  turn_unavailable:
    "this {host} version has not been probed for delivering a message at the start of a session's next turn (turn): messages are delivered when the session is idle, or the session takes them itself, and everything works as usual; to enable it, run batolin doctor --probe (it starts a test session and uses a little of your usage)",
  resident_unread: "cannot read the environment of the {host} resident process {pid}",
  resident_serves: "the {host} resident process {pid} serves {env}{how}",
  resident_env:
    "the {host} resident process {pid} carries {names}{how}: every background session it serves gets them, and they change how it reaches the model or which batolin it talks to; stop the host's resident process and start it again from a clean terminal",
  resident_proxy:
    "the {host} resident process {pid} carries {names}{how}: background sessions go on using these proxy and certificate settings; if you did not set them on purpose, stop the host's resident process and start it again from a clean terminal",
  resident_also: "the {host} resident process {pid} also carries: {names}{how}",
  resident_best_effort:
    " (read with ps on macOS as a best effort: a name may be missing or misread)",
  session_variable: "{name} (a session variable, emptied for instances)",
  lookup_over:
    "the processes of {n} caller(s) could not be read, last at {time}: {why}; they counted as an agent session's then, and it has recovered: they can be read now",
  lookup_failed:
    "in the last hour the processes of {n} caller(s) could not be read, last at {time}: {why}; without a credential such a caller counts as an agent session's, your own commands too, until they can be read again",
  plugin_refused:
    "no message reaches the sessions of {which}: it still runs the older plugin {was}, which does not work with batolin {batolin}. The plugin is up to date ({version}); restart it",
  plugin_refused_which:
    "no message reaches {which}, open since {time} (process {pid}): it still runs the older plugin {was}, which does not work with batolin {batolin}. The plugin is up to date ({version}); only that one needs a restart",
  plugin_refused_disk_unknown:
    "{which} still runs batolin's plugin {was}, which does not work with batolin {batolin}: no message reaches its sessions until you restart it",
  plugin_may_be_old:
    "the plugin is up to date ({version}), but a dsh that is open may still run the older one: restart it",
  plugin_not_reloaded:
    "the plugin is up to date ({version}), but {which}, which is open, still runs the older {was}: restart it",
  plugin_not_reloaded_which:
    "the plugin is up to date ({version}), but {which}, open since {time} (process {pid}), still runs the older {was}. Only that one needs a restart",
  plugin_not_reloaded_disk_unknown:
    "{which} still runs batolin's plugin {was}: restart it to load {batolin}",
  plugin_old_on_disk:
    "the plugin of {which} is an older one, {disk}, on disk too: run batolin start, which brings it up to date, then restart that dsh",
  asked_by_session:
    "run from an agent session, batolin doctor does not see what only you are told, such as an open dsh with an older plugin or a session that is not the seat it joined: run it in your own terminal for those",
  plugin_home: "a {host} with {home}",
  plugin_profile: "{host} (profile {profile})",

  // Accounts, hooks, the skill and Antigravity's plugin.
  not_taken_in:
    "seat {seat} on line {line} runs in {account}, which is not taken in, so it is not started ({others}): run {command}, or name an account that is taken in with {variable} in the seat's start.env in config.json",
  none_taken_in: "none is",
  those_taken_in: "those that are: {accounts}",
  default_account: "{host}'s default account (no {variable} in its start.env)",
  other_name:
    "seat {seat} on line {line} runs in {account}, which is taken in under another name, so it is not started: {fix}",
  variable_out:
    "take {variable} out of the seat's start.env and env_pass in config.json (it is {host}'s default account)",
  variable_set: "set {variable} to {account} in the seat's start.env in config.json",
  skill_missing:
    "batolin's skill is not in {dir}: sessions of this account are not pointed at batolin guide when it matters; run batolin start",
  skill_older: "batolin's skill in {file} is of an older version: batolin start updates it",
  skill_occupied:
    "{file} is something else (not this batolin's): batolin leaves it alone; batolin guide works without the skill",
  skill_linked:
    "{dir} (or a directory in it) is a symbolic link, often into a repository that gets committed: batolin does not write its skill through it; put it there yourself if you want it (batolin guide works without it)",
  hook_missing:
    "batolin's hook for {events} is not in {file}: sessions you open with this account get no hint at their start and take no messages at the start of a turn; {fix}",
  run_start: "run batolin start",
  hook_link:
    "it is a symbolic link, which batolin start and hook install leave alone: add them yourself (batolin hook print)",
  hook_unreadable:
    "batolin hook install cannot read it ({why}): fix the file first, then run batolin start",
  hook_older:
    "batolin's hook for {events} in {file} is written the older way (it does not run the data directory's fixed entry, and breaks when its program goes): run batolin start",
  entry_link:
    "the hook entry {path} is a symbolic link, which batolin will not write over: delete it, then run batolin start",
  entry_not_file:
    "the hook entry {path} is not a regular file, which batolin will not write over: delete it, then run batolin start",
  entry_links:
    "the hook entry {path} has {n} hard links, which batolin will not write over: delete it, then run batolin start",
  entry_owner:
    "the hook entry {path} is owned by uid {uid}, which batolin will not write over: delete it, then run batolin start",
  entry_not_ours: "{path} is not batolin's hook entry: run batolin start",
  entry_none: "there is no hook entry {path} yet (the hooks run it): run batolin start",
  entry_gone: "the hook entry runs a {what} that is gone ({file}): run batolin start",
  entry_temporary:
    "the hook entry runs a {what} in a temporary place or a package runner's cache ({file}): run batolin start",
  entry_file: "batolin entry file",
  entry_version:
    "the hook entry runs batolin {was}, this command line is {version}: run batolin start",
  entry_unsafe:
    "the hook entry's target does not pass the ownership check (others may change it): {why}",
  agy_rule:
    "{rules} is allowed in {file}: it also lets a session write what batolin prints, other sessions' messages in it, into any file, outside the sandbox and without asking you. To take it out: /permissions in agy, or delete that entry from this file. Antigravity then decides about batolin's commands as about any other, each time; in its auto mode it may still not ask. Rules added under Project or Shared are not looked at here",
  agy_rules:
    "{rules} are allowed in {file}: each also lets a session write what batolin prints, other sessions' messages in it, into any file, outside the sandbox and without asking you. To take them out: /permissions in agy, or delete those entries from this file. Antigravity then decides about batolin's commands as about any other, each time; in its auto mode it may still not ask. Rules added under Project or Shared are not looked at here",
  plugin_occupied:
    "{path} is not this batolin's (another data directory's, or something else): batolin leaves it alone",
  plugin_linked:
    "{dir}, its parent ~/.gemini, plugins/ or {path} is a symbolic link (often into a repository that is committed): batolin does not put its plugin there",
  plugin_unused:
    "batolin's plugin is in {path}, but Antigravity is not enabled: batolin account add --host antigravity turns it on, batolin account rm --host antigravity takes the plugin out",
  plugin_no_config:
    "Antigravity is enabled, but {dir} is not there: open Antigravity once, then run batolin account add --host antigravity",
  plugin_missing:
    "Antigravity is enabled, but batolin's plugin is not in {path}: messages are not brought into its conversations; run batolin account add --host antigravity",
  plugin_older:
    "batolin's plugin in {path} is of an older version: batolin account add --host antigravity updates it",

  // Seats. `{where}` is `where`, or `the_wildcard` later on.
  where: "seat {seat} on line {line}",
  where_is: "{where}: {what}",
  where_does: "{where} {what}",
  where_waits: "{where} is {what}",
  reserved_source:
    "{where}: source is reserved (`From source <name>` names a source); the seat goes on working until it is released or unregistered, and cannot be taken again: give it another name",
  reserved_person:
    "{where}: person is reserved (`From person <user>` names a person); the seat goes on working until it is released or unregistered, and cannot be taken again: give it another name",
  not_reached:
    "{where}: its dsh session is closed, or open in a dsh without batolin's plugin: its messages wait until it is open. If it is open now, run batolin start, then restart that dsh",
  session_not_found:
    "{where}: batolin does not find its session in the accounts taken in, so its messages wait. If it runs in another account: batolin account add <config directory>, then have it join again (batolin account ls lists those taken in)",
  not_reported_yet: "{where} has not reported yet: it reports at its next turn",
  no_hook:
    "{where} is a session you opened without batolin's hook (or it has not had a turn since it was taken): messages it should take at the start of a turn are held, and it gets no hint at its start; install the hook with batolin hook install",
  no_plugin:
    "{where} is a session you opened without batolin's plugin (or it has not had a turn since it was taken): messages it should take at the start of a turn are held, and it gets no hint at its start; put batolin's plugin there with batolin account add --host antigravity",
  name_mismatch:
    "{where} is a session now named {name}, and still this seat: that seat has a live instance, or its name may not be taken by a rename (the rules or {upstream} do not allow it, it has management rights, or it is under a wildcard seat); to move it, use batolin seat rebind or batolin seat unregister",
  not_by_name:
    "The session “{name}” has a name like a seat's, but this computer does not take seats by a session's name. To have it take part, tell it: take part in batolin",
  open_unasked:
    "{seat} runs commands without asking, and it is open to {user}: it may do at once what they write. Put it back to a mode that asks you. Or close it to them: batolin rules explain {seat} --line {line} shows which rule opens it, and the rules file is where to change it",
  batches_full:
    "{where} was handed {batches} batches of messages that are not finished, as many as it may have: since {time} new messages wait until one is finished (its turn ends, or its host confirms it). If it is not working and this stays, {fix}: the messages waiting are sent then, those handed before are shown as unconfirmed",
  stop_and_start:
    "run batolin seat stop {seat} --line {line}, then batolin seat start {seat} --line {line}",
  open_again: "close the session and open it again",
  turn_stopped:
    "{where}: {what}, since {time}. {fix}. What it had been given is in its session already, and is not sent again: once that is dealt with, write to it to go on",
  turn_stopped_only:
    "{where}: {what}, since {time}. What it had been given is in its session already, and is not sent again: write to it to go on",
  turn_fix_dsh: "Sign in with dsh again, or store a key that works in it (dsh web, Models)",
  turn_fix_account: "Sign in to {host} with that account again",
  turn_fix_quota: "Wait for it to come back, or have the seat use another account",
  turn_fix_look: "See what it said: batolin seat show {seat} --line {line} --follow --transcript",
  failed_deliveries: {
    one: "{where} did not get {n} message: its session could not take it. See which with batolin queue {seat} --line {line}",
    other:
      "{where} did not get {n} messages: its session could not take them. See which with batolin queue {seat} --line {line}",
  },
  too_many_restarts:
    "{where} failed: it ended soon after each start ({restarts} restarts within {minutes} minutes) and is not started again; see batolin log, and once the cause is dealt with, run batolin seat clear {seat} --line {line}",
  cannot_start_yet: "{where} cannot start yet: {why}; {fix}",
  untrusted_failed:
    "{where} failed: {why}; {fix}, then run batolin seat clear {seat} --line {line}",
  untrusted_default: "Claude Code has not been trusted in {dir} with the default account",
  untrusted_account: "Claude Code has not been trusted in {dir} with the account {account}",
  trust_command: "run {command}, accept the trust prompt and leave it",
  trust_look:
    "a name here has characters that are not seen as they are (shown as ?): look at it, and only if it is yours, open Claude Code there yourself and accept the trust prompt",
  host_untrusted: "the host has not been trusted in {dir}",
  its_directory: "its directory",
  trust_host: "open the host there once and accept the trust prompt",
  codex_no_repository:
    "{where} cannot start: Codex runs only in a git repository, and {dir} is in none; run git init there, or add --skip-git-repo-check to the seat's start.argv in config.json",
  cannot_start: "{where} cannot start: {why}",
  codex_no_network:
    "{where} has no network, whatever your own Codex settings say: what it needs from there is to be fetched beforehand",
  codex_project_config:
    "{where} does not read its repository's .codex (its MCP servers, hooks and rules among it)",
  mode_in_argv:
    "the seat {seat} gives --permission-mode in start.argv, which batolin does not read: write it as start.permission_mode, or a read-only seat is not kept from changing batolin's configuration",
  key_in_env:
    "{where} has {variables} written into its start.env, which is by its name a key: the value stays in config.json, and in config.json.bak, the copy from before batolin last changed it. Name the variable in start.env_pass instead, and the value stays in neither: it comes from the environment batolin is started in, which has to have it every time, or the seat cannot log in. Now run batolin local stop, then batolin start in a terminal that has it. If anybody may have seen this key, get a new one and revoke it",
  old_values:
    "values that seats had in start.env are still in batolin's old records: {why}. They are cleared the next time batolin starts",
  old_values_space: "{n} MB free on the disk are needed",
  not_started: "{where} is not started: {why}",
  path_mute:
    "{where} runs, since {time}, without these entries of PATH, which its session could write or which depend on the directory it is in: {paths}; it gets messages and cannot answer them: give it a working directory that does not hold batolin (not your home directory), or install batolin elsewhere",
  path_shortened:
    "{where} runs, since {time}, without these entries of PATH, which its session could write or which depend on the directory it is in: {paths}; in the session, run a command from there by its full path, or a project's own with pnpm exec or npx",
  cannot_answer_one:
    "on line {line}, the rules do not let {names} answer you when you write to it (batolin send): to allow it, give the rules version 4 and add person.* to publish.allow",
  cannot_answer:
    "on line {line}, the rules do not let {names} answer you when you write to them (batolin send): to allow it, give the rules version 4 and add person.* to publish.allow",
  day_used:
    "{day}: until then messages wake no session here, and wait for its next turn. To allow more, raise limits.line_day in the line's rules (batolin rules show)",
  day_near: "{day}. To allow more, raise limits.line_day in the line's rules (batolin rules show)",
  line_not_checked: "line {line} could not be looked at: {why}",
  line_nothing:
    "line {line} has nothing yet: it appears when a seat names it, or with batolin line init (it is the current line, which commands without a line look at; batolin line use <line> changes it)",

  // Connections to the local process, and the device's key.
  connections: "{open} of at most {max} connections to the local process: {who}; {past}{holders}",
  operator_who: "your own commands outside sessions",
  operator_then:
    "past it they are refused: look for a script or batolin ui left running many times",
  sessions_who: "the sessions together",
  sessions_then:
    "past it theirs are refused, not yours: look for a session waiting many times over (batolin wait, inbox take)",
  adapters_who: "the adapters",
  adapters_then: "past it another host's is refused",
  waiting_who: "connections that have not been answered yet",
  waiting_then:
    "past it the oldest silent one is closed: look for a program that connects and says nothing",
  holders: "; {list}",
  holds: "{who} has {open}",
  a_session: "{host} session {id}",
  a_host: "a host",
  id_unknown: "not known",
  too_many: "too many connections: yours outside sessions (at most {max})",
  a_process: "process {pid}",
  a_process_named: "process {pid} ({command})",
  reserved:
    "{why}; only how the local process stands could be looked at. Close what holds them, or run batolin local stop, then run this again",
  refused:
    "the local process is running and refused doctor's connection: {why}; nothing else could be checked. Close what holds them (a script, batolin ui left running many times), then run this again",
  key_is: "device key: {id}",
  key_none: "device key: none yet (made when this device joins)",
  key_refused: "device key: refused: {why}",

  // The hub or cloud, seen from here.
  the_hub: "the hub",
  the_cloud: "the cloud",
  key_unusable: "cloud.json or the device key cannot be used: {why}",
  unknown: "unknown",
  setup_passkey:
    "A fingerprint was registered on {time} on the page after setup: with it, accounts can be let run batolin's commands unasked. If that was not you: batolin setup passkey rm, and batolin account allow-batolin --undo",
  setup_passkey_unread:
    "{file} cannot be read ({why}), so no account can be allowed on the page after setup. To register a new fingerprint: batolin setup passkey rm",
  setup_answers:
    "{file} cannot be read ({why}), so no session can have you asked whether you want a helper. Delete it, and they can again",
  leaving:
    "{why}; no line on {hub} is newly taken part in until that is fixed (removing leaving.json gives up the leaves not yet told)",
  not_asked:
    "{hub} lists line {line} for this computer, which has a line {line} of its own: nobody asked here to take part, so it does not, and yours is as it was. To have it take part: batolin device lines add {line}. Not wanted: batolin device lines remove {line}, and the hub lists it no more",
  name_not_registered: "{kind} {name} on line {line} is not registered on {hub}: {code}; {after}",
  kind_seat: "seat",
  kind_source: "source",
  unbound:
    "it can send nothing there until the line's rules list it in sources and bind it to this device in devices (batolin rules push {line})",
  no_thread_yet: "it gets no Thread messages there until it is, tried again {when}",
  no_sending_yet: "it can send nothing there until it is, tried again {when}",
  next_connection: "at the next connection",
  at_time: "at {time}",
  revoked: "this device is revoked on {hub}: batolin device reset-key, then {command}",
  reregister: "this device was offline longer than {hub} allows: join again with {command}",
  replaced: "another connection replaced this device's: batolin device connect",
  not_admitted: "your account is not on {hub}'s admission list: suspended until it is again",
  clock_behind:
    "this machine's clock is {seconds} s behind {hub}'s ({upstream} takes proofs within 60 s)",
  clock_ahead:
    "this machine's clock is {seconds} s ahead of {hub}'s ({upstream} takes proofs within 60 s)",
  not_registered: "{where} is declared but not registered on {upstream}: {why}",
  declared_elsewhere:
    "{where} is declared here, but {holder} holds the name: it does not start here. Take it out of config.json here, or let the name go there: batolin seat unregister {seat} --line {line}",
  another_device: "another device",
  your_device: "your device {name}",
  not_followed:
    "on line {line}, the $sys.seat of seats not on this device is not followed (too many subscribed to): {seats}",
  hub_at: "the LAN hub at {hub}",
  hub_nowhere: "the LAN hub",
  hub_offline:
    "{which} is not online ({when}): its machine may be asleep or off. It is looked for on the network at intervals; batolin device connect looks now",
  hub_not_followed:
    "{which} is not online ({when}): its machine may be asleep or off. A hub of its network at {other} was found and is not followed ({why}): waiting does not help. If it is yours, have this device marked to join again (batolin device rejoin on another of your devices), then batolin device join --lan <address> --rejoin here",
  notice_put_away: "put away on the page {time}: {text}",
  notice_put_away_advice: "put away on the page {time}: {text}; {advice}",
  hub_restored:
    "{which} was restored from a backup (seen {time}). What was changed on it after the backup (a device revoked, rules, a line shared or removed) may have to be done again",
  hub_no_backup:
    "the LAN hub has never been backed up: should this machine be lost, every device joins a new network. batolin hub backup <file>, kept on another machine",
  hub_backup_of_no_use:
    "the LAN hub has a new certificate since its last backup: should this computer be lost, that backup still brings back its accounts, lines and rules, and every computer has to join again. batolin hub backup <file>, kept on another computer",
  hub_backup_old:
    "the LAN hub was last backed up at {time}: should this machine be lost, what was changed since is lost with it. batolin hub backup <file>, kept on another machine",
  hub_offline_long:
    "{which} is not online ({when}): its machine may be asleep or off; if the hub was handed over meanwhile, have this device marked to join again (batolin device rejoin on another of your devices), then batolin device join --lan <address> --rejoin here",
  never_connected: "never connected yet",
  last_connected: "last connected {time}",
  proposals_wait: {
    one: "{n} thing waits for you to confirm: batolin confirm",
    other: "{n} things wait for you to confirm: batolin confirm",
  },
  proposals_expire:
    "{waiting} (a proposal expires: then whoever submitted it has to submit it again)",
  user_reset:
    "the administrator's confirm key was reset locally on the hub's machine ({time}): if it was not you, look at that machine",

  // The hub on this computer.
  hub_unchecked:
    "this machine has a LAN hub: it is checked when batolin doctor runs in your own terminal",
  hub_not_answering:
    "the LAN hub's process (pid {pid}) is there and does not answer: busy, or stuck. If it stays so: batolin hub stop, then batolin hub start (its log: {path})",
  hub_left_running:
    "the LAN hub here is running: {what}. If it is not wanted: batolin hub stop, then batolin hub remove",
  hub_left_enabled:
    "the LAN hub here is enabled, and not started: {what}. If it is not wanted: batolin hub remove",
  hub_not_running:
    "the LAN hub is enabled on this machine but not running: batolin hub start (its log: {path})",
  hub_handed_over:
    "what is left of the LAN hub that was handed over is still here: it only tells computers that have not followed yet where the network went. Once every computer has followed, remove it with batolin hub remove",
  hub_handed_over_done:
    "what is left of the LAN hub that was handed over is still here, and every computer has already followed: it is no longer needed; remove it with batolin hub remove",
  hub_says: "the LAN hub: {what}",
  hub_same_user:
    "the LAN hub's data is this user's, and this user's sessions (attached to a host account) can change it directly: a separate operating system user for the hub is recommended",
  hub_idle_sleep: "the hub could not ask the system not to sleep while idle: {why}",
  no_passphrase_yet:
    "you have set no batolin passphrase on this computer yet. A second computer of yours, another line, and sharing a line of yours take one. In your own terminal: batolin device passphrase",
  hub_listen_lost:
    "the hub's LAN address {address} (given with --listen) is not this machine's any more: it listens on 127.0.0.1 only; batolin hub start --listen <address>",
  hub_address_lost:
    "the hub's LAN address {address} on {interface} is gone or no longer qualifies: it listens on 127.0.0.1 only; batolin hub start --listen <address>",
  its_interface: "its interface",
  mdns_unavailable:
    "mDNS cannot be used here: whether two hubs advertise this network was not checked",
  hub_twice:
    "{n} hubs advertise this network (certificates {list}): an old hub back after a restore, or the network split; stop the one that should not run",

  // --probe (doctor-probe.ts).
  probe_timeout: "--timeout takes a whole number of seconds",
  probe_yes: "--probe needs --yes when not run in a terminal",
  probe_ask:
    "doctor --probe starts a test Claude Code session, which uses some of your usage. Continue?",
  probe_not_run: "probe not run",
  probe_passed:
    'probe passed on Claude Code {version}: "priority":"later" waits for the end of the turn; recorded',
  probe_not_supported:
    'probe on Claude Code {version}: "priority":"later" does not wait for the end of the turn ({why}); nothing recorded',
  probe_failed: "probe failed at {step}: {why}; nothing recorded",
  probe_failed_on: "probe failed at {step} on Claude Code {version}: {why}; nothing recorded",
  probe_removed: "removed a session an earlier probe left: {name}",
  probe_interrupted: "interrupted",
  probe_out_of_time: "the probe's time limit passed",
  probe_no_version: "cannot read the Claude Code version",
  probe_not_cleaned: "the test session was not cleaned up: {why}",
  probe_not_recorded: "the version could not be recorded: {why}",
  ps_failed: "ps failed",

  hub_may_wait:
    "{off}. Or it waits for an answer, having said before that another hub was made with its key: batolin hub superseded, on the hub's computer",
  hub_other_works:
    "another hub of this network was made with this one's key (certificate {code}, at {origin}): this one goes on as it was. batolin hub superseded asks whether it is one you restored",
  hub_other_waits:
    "another hub of this network was made with this one's key (certificate {code}, at {origin}): this one takes nothing until you answer. batolin hub superseded asks whether it is one you restored",
  hub_other_not_yours:
    "another hub of this network was made with this one's key (certificate {code}, at {origin}), and you said it is not yours: somebody has a backup of this hub. batolin hub rekey, on a device of the administrator, gives it a new certificate",
} as const;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "后面不能再写别的"],
  with_probe: ["cc8916e4", "--yes、--cwd、--timeout 要和 --probe 一起用"],
  checking: ["7d612569", "检查这台电脑上的 batolin"],
  data_dir: ["9df0c20f", "数据目录：{dir}（检查通过）"],
  local_process: ["073d5345", "后台进程：pid {pid}，版本 {version}，{time} 启动"],
  command_line: ["f4b2f6a6", "命令行：版本 {version}"],
  hub_is: ["ab3d80b4", "中枢：{state}"],
  cloud_is: ["2b17c022", "云端：{state}"],
  state_connecting: ["3d6df245", "正在连"],
  state_connected: ["12a7bd86", "已连上"],
  state_offline: ["8e2c7ac5", "没有连上"],
  state_replaced: ["6c1aa504", "已由另一个连接接替"],
  state_revoked: ["4bb47f18", "已吊销"],
  state_reregister_required: ["18b75418", "要重新登记"],
  state_not_admitted: ["a0422534", "没有被接纳"],
  state_unusable: ["37233ae1", "用不了"],
  builtin_running: ["c071cf5f", "在运行"],
  builtin_starting: ["59dbf36d", "正在启动"],
  builtin_backoff: ["42b6c478", "稍后再试"],
  builtin_unavailable: ["ba691ba0", "用不了"],
  builtin_disabled: ["17eb3c01", "已停用"],
  builtin_stopping: ["9ea90488", "正在停下"],
  builtin_waiting_external: ["1c17927b", "在等外部的适配器断开"],
  state_at: ["c624db8c", "{state}（{origin}）"],
  not_joined: ["d2f2c284", "没有加入"],
  cloud_unknown: ["c491aed0", "不清楚（后台进程太旧）"],
  rules_ok: ["ea621c28", "规则和 config.json：没有问题"],
  rules_problems: ["04badcc5", "规则和 config.json：有问题（英文的几条是检查程序的原话）"],
  rules_drafts: ["3e4045b3", "规则和 config.json：有草稿和生效的规则不一样"],
  draft_differs: [
    "ee94ee3b",
    "这份规则草稿和{upstream}上 line {line} 的不一样：{keys}。现在生效的是{upstream}上的，这份只是草稿",
  ],
  draft_behind: [
    "8816e041",
    "这份规则草稿和{upstream}上 line {line} 的不一样：{keys}。现在生效的是{upstream}上的，这份只是草稿。它不是照{upstream}现在的规则改的，提交不了：先 pull，再把你的改动加回去",
  ],
  draft_push: ["c328842e", "想用草稿：batolin rules push <line>"],
  draft_pull: [
    "64109f67",
    "想换成{upstream}的：batolin rules pull <line>。草稿会留成 rules.json.bak，以前留的那份会盖掉",
  ],
  builtin_is: ["03743049", "内置适配器：{host} {state}"],
  builtin_pid: ["25b5dc8b", "内置适配器：{host} {state}（pid {pid}）"],
  adapters_none: ["4d50c19b", "适配器：没有在线的"],
  adapters_online: ["6688f140", "适配器：{n} 个在线"],
  adapter: ["b84cb306", "  {adapter}，{time} 起在线"],
  adapter_builtin: ["8a5d456f", "  {adapter}（内置），{time} 起在线"],
  note: ["0ef3dcb3", "附注：{text}"],
  error: ["6036b359", "错误：{text}"],
  warning: ["e213f9f4", "警告：{text}"],
  info: ["ab1ed849", "说明：{text}"],
  n_errors: ["b9c2a9a2", "{n} 个错误"],
  n_warnings: ["c4958171", "{n} 个警告"],
  counts: ["a34678ce", "{errors}，{warnings}，{n} 条说明"],

  disabled: [
    "6247f3aa",
    "batolin 停用着（执行过 batolin uninstall）：后台进程不会自己启动，hook 也不出声。重新启用：batolin start",
  ],
  language_env: [
    "aba45295",
    "batolin 跟你说话用的语言：BATOLIN_LANG 不是 zh，也不是 en，跳过了它。要自己选：batolin language zh、en 或 system",
  ],
  language_unreadable: [
    "4232ca7f",
    "batolin 跟你说话用的语言：读不了 language.json，跳过了它。要自己选：batolin language zh、en 或 system",
  ],
  language_none: [
    "b617e865",
    "batolin 跟你说话用的语言：language.json 里写的不是 zh、en、system 之一，跳过了它。要自己选：batolin language zh、en 或 system",
  ],
  version_differs: [
    "ab7a7291",
    "后台进程是 {was} 版，命令行是 {version}。执行 batolin local stop，下一条命令会用装好的版本启动它",
  ],
  no_adapter: ["90732340", "{host} 的适配器没有在线：声明为 {host} 的席位不会启动"],
  builtin_down: [
    "2329193b",
    "内置的 {host} 适配器没有在运行：{why}。想改用外部适配器，把 config.json 里的 adapters.{host}.builtin 设成 false",
  ],
  builtin_gone: ["d19e2fd8", "之前记下的 {path} 不见了，也没有找到别的。重新找：batolin start"],
  builtin_not_on_path: ["14aac9fa", "PATH 里没有它的宿主命令"],
  builtin_exited: ["f40a2598", "它退出了（{code}），{time} 再启动"],
  unlisted: ["8ac89d34", "{host} 适配器列不出 {env} 里的会话，看不到那里的会话"],
  default_env: ["d921a23f", "默认环境"],
  cleared_builtin: [
    "6c333175",
    "每个实例里的 {name} 都会被清掉：batolin 把它当作 {host} 的会话变量，而 {other} 适配器要靠它选账号",
  ],
  cleared: [
    "157ac5ec",
    "每个实例里的 {name} 都会被清掉：{host} 适配器说它只属于会话，而 {other} 适配器要靠它选账号",
  ],
  turn_unavailable: [
    "03b1e6c0",
    "一切照常，只是还没试过这个版本的 {host} 能不能在会话下一轮开始时送消息（turn）：现在是会话空闲时送到，或者会话自己来取。要启用它：batolin doctor --probe（会启动一个测试会话，用掉一点你的额度）",
  ],
  resident_unread: ["ea9b3cfa", "读不出 {host} 常驻进程 {pid} 的环境变量"],
  resident_serves: ["7ebd89e4", "{host} 的常驻进程 {pid} 服务的是 {env}{how}"],
  resident_env: [
    "918967d5",
    "{host} 的常驻进程 {pid} 带着 {names}{how}，它服务的每个后台会话都会拿到。这会改变会话怎么连模型，或者连到哪个 batolin。停掉这个常驻进程，在干净的终端里重新启动",
  ],
  resident_proxy: [
    "f8e3e69d",
    "{host} 的常驻进程 {pid} 带着 {names}{how}，后台会话会一直用这些代理和证书设置。不是你特意设的话，停掉这个常驻进程，在干净的终端里重新启动",
  ],
  resident_also: ["425faf1e", "{host} 的常驻进程 {pid} 还带着：{names}{how}"],
  resident_best_effort: ["b81b69d6", "（在 macOS 上用 ps 尽量读的，可能漏掉或者读错名字）"],
  session_variable: ["77764c60", "{name}（会话变量，启动实例时会清空）"],
  lookup_over: [
    "89f56613",
    "有 {n} 个调用者的进程当时读不出来，最近一次是 {time}：{why}。那时它们都按会话对待。现在已经恢复，读得出来了",
  ],
  lookup_failed: [
    "88efe2c3",
    "你自己的命令现在可能也按会话对待：最近一小时有 {n} 个调用者的进程读不出来，最近一次是 {time}：{why}。没有凭证的调用者都这样，到读得出来为止",
  ],
  plugin_refused: [
    "32e167d3",
    "消息送不到 {which} 的会话：它还在用旧插件 {was}，和 batolin {batolin} 不能一起工作。插件已经更新到 {version}，重启它就好",
  ],
  plugin_refused_which: [
    "19f1d64a",
    "消息送不到 {time} 打开的 {which}（进程 {pid}）：它还在用旧插件 {was}，和 batolin {batolin} 不能一起工作。插件已经更新到 {version}，只要重启这一个",
  ],
  plugin_refused_disk_unknown: [
    "5e7728dd",
    "消息送不到 {which} 的会话：它用的还是 batolin 的旧插件 {was}，和 batolin {batolin} 不能一起工作。重启它就好",
  ],
  plugin_may_be_old: [
    "44b126fc",
    "插件已经更新到 {version}，但正开着的 dsh 可能还在用旧的：重启它",
  ],
  plugin_not_reloaded: [
    "21acf05c",
    "插件已经更新到 {version}，但正开着的 {which} 还在用旧的 {was}：重启它就好",
  ],
  plugin_not_reloaded_which: [
    "45a09e24",
    "插件已经更新到 {version}，但 {time} 打开的 {which} 还在用旧的 {was}（进程 {pid}）。只要重启这一个",
  ],
  plugin_not_reloaded_disk_unknown: [
    "59d34673",
    "{which} 用的还是 batolin 的旧插件 {was}：重启它才会用上 {batolin}",
  ],
  plugin_old_on_disk: [
    "63091817",
    "{which} 装着的插件也还是旧的 {disk}：先执行 batolin start 更新它，再重启这个 dsh",
  ],
  asked_by_session: [
    "0d716557",
    "在会话里执行的 batolin doctor 看不到只告诉你本人的几项，例如哪个开着的 dsh 还在用旧插件、哪个会话没有当上它加入的席位：要看这些，在你自己的终端里执行它",
  ],
  plugin_home: ["ed617bd3", "{host}（{home}）"],
  plugin_profile: ["91438691", "{host}（profile {profile}）"],

  not_taken_in: [
    "0a71eb7a",
    "line {line} 上的席位 {seat} 没有启动：它用的是 {account}，batolin 还没有在用（{others}）。执行 {command}；或者在 config.json 里这个席位的 start.env 里，用 {variable} 写一个已经在用的账号",
  ],
  none_taken_in: ["c1bdcd15", "现在一个都没有"],
  those_taken_in: ["8c91644b", "已经在用的：{accounts}"],
  default_account: ["db9f4222", "{host} 的默认账号（start.env 里没有写 {variable}）"],
  other_name: [
    "59b1cb76",
    "line {line} 上的席位 {seat} 没有启动：它用的账号 {account}，batolin 是用另一个名字登记的。{fix}",
  ],
  variable_out: [
    "3d25ae49",
    "从 config.json 里这个席位的 start.env 和 env_pass 中去掉 {variable}（它就是 {host} 的默认账号）",
  ],
  variable_set: [
    "15d425d5",
    "在 config.json 里这个席位的 start.env 中，把 {variable} 设成 {account}",
  ],
  skill_missing: [
    "420f6268",
    "{dir} 里没有 batolin 的 skill，这个账号的会话在需要时不会想到去看 batolin guide。执行 batolin start",
  ],
  skill_older: ["309956d6", "{file} 是旧版的 skill，更新它：batolin start"],
  skill_occupied: [
    "fa283dd7",
    "{file} 不是这个 batolin 的，没有动它。没有这个 skill，batolin guide 照样能用",
  ],
  skill_linked: [
    "74a097cc",
    "{dir}（或者里面的某个目录）是符号链接，多半指向一个会提交的仓库，batolin 不往里写 skill。想要的话自己放进去（没有它，batolin guide 照样能用）",
  ],
  hook_missing: [
    "ba87b0df",
    "你用这个账号打开的会话，启动时没有提示，一轮开始时也取不到消息：{file} 里没有 batolin 的 hook（{events}）。{fix}",
  ],
  run_start: ["10ef1e65", "执行 batolin start"],
  hook_link: [
    "d0800a9f",
    "它是符号链接，batolin start 和 hook install 都不会动它：自己加进去（内容看 batolin hook print）",
  ],
  hook_unreadable: [
    "ae036f04",
    "batolin hook install 读不了它（{why}）：先把文件修好，再执行 batolin start",
  ],
  hook_older: [
    "0aabe1e8",
    "{file} 里 batolin 的 hook（{events}）是旧的写法：它不经过数据目录里固定的入口，原来的程序没了它就失效。执行 batolin start",
  ],
  entry_link: [
    "010539ee",
    "hook 的入口 {path} 是符号链接，batolin 不会覆盖它：删掉它，再执行 batolin start",
  ],
  entry_not_file: [
    "0c631991",
    "hook 的入口 {path} 不是普通文件，batolin 不会覆盖它：删掉它，再执行 batolin start",
  ],
  entry_links: [
    "ad7f41ec",
    "hook 的入口 {path} 有 {n} 个硬链接，batolin 不会覆盖它：删掉它，再执行 batolin start",
  ],
  entry_owner: [
    "bb0912e7",
    "hook 的入口 {path} 属于 uid {uid}，batolin 不会覆盖它：删掉它，再执行 batolin start",
  ],
  entry_not_ours: ["67b56339", "{path} 不是 batolin 的 hook 入口：执行 batolin start"],
  entry_none: ["09731f6c", "还没有 hook 的入口 {path}（hook 都要经过它）：执行 batolin start"],
  entry_gone: ["a1c9516f", "hook 的入口要用的 {what} 不见了（{file}）：执行 batolin start"],
  entry_temporary: [
    "3ea8dfd9",
    "hook 的入口用的 {what} 在临时目录或包管理器的缓存里（{file}），随时可能没有：执行 batolin start",
  ],
  entry_file: ["a344ec1b", "batolin 入口文件"],
  entry_version: [
    "d6273939",
    "hook 的入口用的是 batolin {was}，命令行是 {version}：执行 batolin start",
  ],
  entry_unsafe: ["1b61fd09", "别人可能改得了 hook 入口指向的程序，归属检查没有通过：{why}"],
  agy_rule: [
    "d25a6bbb",
    "不会问你，也不受沙箱限制：{file} 里允许了 {rules}，会话可以借它把 batolin 输出的内容（里面有别的会话发来的消息）写进任何文件。要去掉：在 agy 里用 /permissions，或者从这个文件里删掉。去掉之后，Antigravity 对 batolin 的命令和对别的命令一样，每次都自己判断；在它的 auto 模式下可能还是不问。加在 Project 或 Shared 里的规则这里不查",
  ],
  agy_rules: [
    "f3929b3a",
    "不会问你，也不受沙箱限制：{file} 里允许了 {rules}，会话可以借它把 batolin 输出的内容（里面有别的会话发来的消息）写进任何文件。要去掉：在 agy 里用 /permissions，或者从这个文件里删掉。去掉之后，Antigravity 对 batolin 的命令和对别的命令一样，每次都自己判断；在它的 auto 模式下可能还是不问。加在 Project 或 Shared 里的规则这里不查",
  ],
  plugin_occupied: [
    "9ef4034f",
    "{path} 不是这个 batolin 的（是另一个数据目录的，或者是别的东西），没有动它",
  ],
  plugin_linked: [
    "3dc4edab",
    "{dir}、它上面的 ~/.gemini、plugins/ 或 {path} 是符号链接（多半指向一个会提交的仓库），batolin 不往那里装插件",
  ],
  plugin_unused: [
    "4c124623",
    "{path} 里有 batolin 的插件，但 Antigravity 没有打开。打开：batolin account add --host antigravity；去掉插件：batolin account rm --host antigravity",
  ],
  plugin_no_config: [
    "60ab0f4e",
    "Antigravity 打开了，但 {dir} 不存在。先打开一次 Antigravity，再执行 batolin account add --host antigravity",
  ],
  plugin_missing: [
    "0e3ea00d",
    "消息进不了 Antigravity 的对话：它打开了，但 {path} 里没有 batolin 的插件。执行 batolin account add --host antigravity",
  ],
  plugin_older: [
    "0ed20e58",
    "{path} 里 batolin 的插件是旧版，更新它：batolin account add --host antigravity",
  ],

  where: ["49096d4a", "line {line} 上的席位 {seat}"],
  where_is: ["28eca7b0", "{where}：{what}"],
  where_does: ["50eaf35e", "{where} {what}"],
  where_waits: ["c5a540c3", "{where} {what}"],
  reserved_source: [
    "30c60c49",
    "{where}：source 是保留的名字（`From source <name>` 说的是来源）。这个席位现在还能用，释放或注销之后就不能再用这个名字了，给它换一个",
  ],
  reserved_person: [
    "baa78572",
    "{where}：person 是保留的名字（`From person <user>` 说的是人）。这个席位现在还能用，释放或注销之后就不能再用这个名字了，给它换一个",
  ],
  not_reached: [
    "e07d370f",
    "{where} 的消息在等着：它的 dsh 会话关了，或者开在没有 batolin 插件的 dsh 里。现在是开着的话，执行 batolin start，再重启那个 dsh",
  ],
  session_not_found: [
    "f272c141",
    "{where}：在已接入的账号里找不到它的会话，它的消息都在等。要是它用的是别的账号：执行 batolin account add <config directory>，再让它重新加入（batolin account ls 列出已接入的）",
  ],
  not_reported_yet: ["2e4821f7", "{where} 还没有报到，下一轮开始时会报到"],
  no_hook: [
    "a9110b7f",
    "{where} 收不到一轮开始时该取的消息，启动时也没有提示：你打开这个会话时没有 batolin 的 hook（或者它加入之后还没有过一轮）。装上 hook：batolin hook install",
  ],
  no_plugin: [
    "8b125209",
    "{where} 收不到一轮开始时该取的消息，启动时也没有提示：你打开这个对话时没有 batolin 的插件（或者它加入之后还没有过一轮）。装上插件：batolin account add --host antigravity",
  ],
  name_mismatch: [
    "08deae31",
    "{where} 的会话已经改名为 {name}，但席位没有跟着变。可能是那个席位正有会话在用；也可能是不许靠改名占用它（规则或{upstream}不允许、它有管理权，或者它属于一个通配席位）。要换过去：batolin seat rebind，或 batolin seat unregister",
  ],
  not_by_name: [
    "a26e03be",
    "会话 “{name}” 的名字像席位名，但这台电脑不按会话名认领。要它参加，在那个会话里说：参加 batolin",
  ],
  open_unasked: [
    "d012a8ef",
    "{seat} 不问你就执行，而它放开给了 {user}：TA 写来的话它可能直接照做。改回会问你的模式；或者不再放开：先看是规则里哪一条，batolin rules explain {seat} --line {line}，再到规则文件里改",
  ],
  batches_full: [
    "f0be8fb3",
    "{where} 从 {time} 起收不到新消息：已经交给它 {batches} 批，都还没有处理完，到上限了。处理完一批（那一轮结束，或者宿主确认）才会再送。要是它没有在干活、又一直这样，{fix}：等着的消息到时会送出，之前交给它的会显示为 unconfirmed（没有回执）",
  ],
  stop_and_start: [
    "73b0e60a",
    "先执行 batolin seat stop {seat} --line {line}，再执行 batolin seat start {seat} --line {line}",
  ],
  open_again: ["007509f7", "关掉这个会话再打开"],
  turn_stopped: [
    "b6f6db52",
    "{where}：{what}（从 {time} 起）。{fix}。已经交给它的在会话里了，不会再送一遍：处理好之后，再发一条让它接着做",
  ],
  turn_stopped_only: [
    "1cf878e7",
    "{where}：{what}（从 {time} 起）。已经交给它的在会话里了，不会再送一遍：再发一条让它接着做",
  ],
  turn_fix_dsh: ["c7fd5d72", "用 dsh 重新登录，或者在 dsh 里存一个能用的密钥（dsh web 的 Models）"],
  turn_fix_account: ["9bf3714e", "用那个账号重新登录 {host}"],
  turn_fix_quota: ["705bd6a7", "等额度恢复，或者让席位换一个账号"],
  turn_fix_look: [
    "b8a37e8a",
    "看它说了什么：batolin seat show {seat} --line {line} --follow --transcript",
  ],
  failed_deliveries: [
    "3965a984",
    "{where} 有 {n} 条消息没有收到：它的会话收不下。看是哪些：batolin queue {seat} --line {line}",
  ],
  too_many_restarts: [
    "91a17a8f",
    "{where} 不会再启动了：它每次启动后很快就退出（{minutes} 分钟内重启了 {restarts} 次）。原因看 batolin log，处理好之后执行 batolin seat clear {seat} --line {line}",
  ],
  cannot_start_yet: ["c4ba3205", "{where} 还不能启动：{why}。{fix}"],
  untrusted_failed: [
    "5449e8eb",
    "{where} 没有启动起来：{why}。{fix}，然后执行 batolin seat clear {seat} --line {line}",
  ],
  untrusted_default: ["06dd3efd", "Claude Code 还没有信任 {dir}（默认账号）"],
  untrusted_account: ["2702b93a", "Claude Code 还没有信任 {dir}（账号 {account}）"],
  trust_command: ["4009777a", "执行 {command}，接受信任提示后退出"],
  trust_look: [
    "8a160f50",
    "先看清楚：名字里有看不见的字符（显示成 ?）。确定是你自己的，再到那里打开 Claude Code，接受信任提示",
  ],
  host_untrusted: ["1cd7dca2", "宿主还没有信任 {dir}"],
  its_directory: ["fbf934a7", "它的目录"],
  trust_host: ["875696cc", "在那里打开一次宿主，接受信任提示"],
  codex_no_repository: [
    "d067d96d",
    "{where} 启动不了：Codex 只在 git 仓库里运行，{dir} 不在任何仓库里。在那里执行 git init，或者在 config.json 里给这个席位的 start.argv 加上 --skip-git-repo-check",
  ],
  cannot_start: ["496cb88c", "{where} 启动不了：{why}"],
  codex_no_network: [
    "13e8212d",
    "{where} 没有网络，不管你自己的 Codex 怎么设置。要从网上取的东西得事先取好",
  ],
  codex_project_config: [
    "0d094408",
    "{where} 不读仓库里的 .codex（包括里面的 MCP 服务器、hook 和规则）",
  ],
  mode_in_argv: [
    "1226986e",
    "席位 {seat} 的 --permission-mode 写在 start.argv 里，batolin 不读那里。要写成 start.permission_mode，不然就算你写的是只读，也拦不住它改 batolin 的配置",
  ],
  key_in_env: [
    "719b8ca9",
    "{where} 的 start.env 里写着 {variables}，看名字是密钥：它的值会留在 config.json 里，也留在 batolin 上次改它之前存的 config.json.bak 里。改成把变量名写进 start.env_pass，值就不留在这些文件里：它取自启动 batolin 时的环境，以后每次启动 batolin 都要有这个变量，没有的话席位会登录不上。现在先执行 batolin local stop，再在设了它的终端里执行 batolin start。这把密钥要是给别人看到过，换一把新的，把它作废",
  ],
  old_values: [
    "313de10d",
    "席位以前写在 start.env 里的值，还留在 batolin 的旧记录里：{why}。下次启动 batolin 时再清",
  ],
  old_values_space: ["d80de1af", "磁盘上要有 {n} MB 空着"],
  not_started: ["30ddf32e", "{where} 没有启动：{why}"],
  path_mute: [
    "4d2aef3e",
    "{where} 从 {time} 起运行时，PATH 里去掉了这几项（它的会话能改写它们，或者它们随所在目录而变）：{paths}。它收得到消息，但回不了：给它换一个里面没有 batolin 的工作目录（不要用主目录），或者把 batolin 装到别处",
  ],
  path_shortened: [
    "bebb5634",
    "{where} 从 {time} 起运行时，PATH 里去掉了这几项（它的会话能改写它们，或者它们随所在目录而变）：{paths}。在会话里用到那里的命令时写完整路径；项目自己的命令用 pnpm exec 或 npx",
  ],
  cannot_answer_one: [
    "26512779",
    "line {line} 的规则不让 {names} 回复你（你用 batolin send 写给它时）。要允许：把规则的 version 改成 4，在 publish.allow 里加上 person.*",
  ],
  cannot_answer: [
    "17d819e4",
    "line {line} 的规则不让 {names} 回复你（你用 batolin send 写给它们时）。要允许：把规则的 version 改成 4，在 publish.allow 里加上 person.*",
  ],
  day_used: [
    "22cc148f",
    "{day}：在那之前，消息叫不醒这里的会话，要等它自己的下一轮。要放宽，调高这条 line 规则里的 limits.line_day（batolin rules show）",
  ],
  day_near: [
    "fd0c5936",
    "{day}。要放宽，调高这条 line 规则里的 limits.line_day（batolin rules show）",
  ],
  line_not_checked: ["33e44a8c", "没能查看 line {line}：{why}"],
  line_nothing: [
    "18958f63",
    "line {line} 里还什么都没有：有席位用到它，或者执行 batolin line init，它才出现。它是默认的 line，命令没有写明 line 时看的就是它（要换：batolin line use <line>）",
  ],

  connections: ["2adbd84f", "后台进程的连接用了 {open} 个，最多 {max} 个：{who}。{past}{holders}"],
  operator_who: ["477aa470", "你自己在会话外执行的命令"],
  operator_then: ["4047b1b3", "超过就会被拒绝。看看是不是有脚本，或者 batolin ui 开了很多个没有关"],
  sessions_who: ["a71c8219", "所有会话加在一起"],
  sessions_then: [
    "253c58de",
    "超过之后被拒绝的是会话，不是你。看看是不是有会话同时等了很多次（batolin wait、inbox take）",
  ],
  adapters_who: ["88f0f881", "适配器"],
  adapters_then: ["e0d550d9", "超过之后，再来的宿主会被拒绝"],
  waiting_who: ["6fc4d7ff", "还没有得到回应的连接"],
  waiting_then: [
    "fa8fb4b8",
    "超过之后，最早那个不出声的会被断开。看看是不是有程序连上来又什么都不说",
  ],
  holders: ["bb479d09", "。{list}"],
  holds: ["8f41fd4f", "{who} 占了 {open} 个"],
  a_session: ["70c59ee9", "{host} 的会话 {id}"],
  a_host: ["610cbdbb", "某个宿主"],
  id_unknown: ["b99520f7", "（不清楚是哪个）"],
  too_many: ["e001aef5", "连接太多：你自己在会话外的命令（最多 {max} 个）"],
  a_process: ["d174645e", "进程 {pid}"],
  a_process_named: ["6cf17253", "进程 {pid}（{command}）"],
  reserved: [
    "e2c17f70",
    "{why}。只查得了后台进程的情况。关掉占着连接的程序，或者执行 batolin local stop，再执行一次这条命令",
  ],
  refused: [
    "ee0569b7",
    "后台进程在运行，但拒绝了 doctor 的连接：{why}。别的都没能检查。关掉占着连接的程序（脚本，或者开了很多个的 batolin ui），再执行一次这条命令",
  ],
  key_is: ["83e336c0", "电脑的密钥：{id}"],
  key_none: ["b47a8c10", "电脑的密钥：还没有（这台电脑加入时生成）"],
  key_refused: ["f3bd193e", "电脑的密钥用不了：{why}"],

  the_hub: ["03cd90c9", "中枢"],
  the_cloud: ["51c1d66e", "云端"],
  key_unusable: ["68a5de19", "cloud.json 或这台电脑的密钥用不了：{why}"],
  unknown: ["b23a6a84", "不清楚"],
  setup_passkey: [
    "7a07bc5c",
    "{time} 在装好以后的一页上登记过一把指纹：用它能放行账号，让会话执行 batolin 的命令不再问你。不是你登记的：执行 batolin setup passkey rm，再执行 batolin account allow-batolin --undo",
  ],
  setup_passkey_unread: [
    "d315c745",
    "{file} 读不出来（{why}），所以在装好以后的一页上放行不了账号。要重新登记指纹：batolin setup passkey rm",
  ],
  setup_answers: [
    "0f437d01",
    "{file} 读不出来（{why}），所以会话没法请你决定要不要帮手。删掉它，就又可以了",
  ],
  leaving: [
    "c37b85ff",
    "{why}。修好之前，不会参加 {hub} 上新的 line（删掉 leaving.json，等于放弃还没有告诉对方的那几次退出）",
  ],
  not_asked: [
    "e1af5b7f",
    "{hub} 给这台电脑列了 line {line}，而这台电脑上已经有一条自己的 {line}。没有人在这台电脑上要参加它，所以没有参加，你自己的那条照旧。要参加：batolin device lines add {line}。不要它：batolin device lines remove {line}，中枢就不再列它",
  ],
  name_not_registered: [
    "45f840a4",
    "line {line} 上的{kind} {name} 没有在 {hub} 登记：{code}。{after}",
  ],
  kind_seat: ["5d2c13d6", "席位"],
  kind_source: ["41cf6794", "来源"],
  unbound: [
    "608e00d5",
    "现在什么都发不过去：要先在这条 line 的规则里，把它写进 sources，并在 devices 里绑定到这台电脑（batolin rules push {line}）",
  ],
  no_thread_yet: ["6a0494bd", "登记之前收不到那边 Thread 里的消息，{when} 再试"],
  no_sending_yet: ["aca8a2cc", "登记之前什么都发不过去，{when} 再试"],
  next_connection: ["df27355c", "下次连上时"],
  at_time: ["5458c148", "到 {time}"],
  revoked: ["25bf6281", "这台电脑在 {hub} 上被吊销了。先 batolin device reset-key，再 {command}"],
  reregister: ["e5d37677", "这台电脑离线太久，超过了 {hub} 允许的时间。重新加入：{command}"],
  replaced: ["eb2c9b68", "另一个连接顶替了这台电脑：batolin device connect"],
  not_admitted: ["7d71e346", "你的账号不在 {hub} 的准入名单里，先停用，回到名单里就恢复"],
  clock_behind: [
    "5720d597",
    "这台电脑的时钟比 {hub} 慢 {seconds} 秒（{upstream}只接受相差 60 秒以内的）",
  ],
  clock_ahead: [
    "9a3ee0fc",
    "这台电脑的时钟比 {hub} 快 {seconds} 秒（{upstream}只接受相差 60 秒以内的）",
  ],
  not_registered: ["2165f801", "{where} 声明了，但没有在{upstream}登记：{why}"],
  declared_elsewhere: [
    "cc9a502b",
    "{where} 不会在这里启动：这里声明了它，但名字在{holder}那里。从这里的 config.json 去掉它，或者到那边放掉名字：batolin seat unregister {seat} --line {line}",
  ],
  another_device: ["2fe5d7fa", "另一台电脑"],
  your_device: ["66fd9086", "你的电脑 {name} "],
  not_followed: [
    "4f5b7732",
    "line {line} 上，这几个不在这台电脑的席位，看不到它们的状态变化（$sys.seat 订阅得太多）：{seats}",
  ],
  hub_at: ["6e1aae83", "{hub} 上的局域网中枢"],
  hub_nowhere: ["484b7923", "局域网中枢"],
  hub_offline: [
    "406b2424",
    "{which}不在线（{when}）：那台电脑可能睡着了，或者关了。batolin 会隔一阵在网络里找一次；现在就找：batolin device connect",
  ],
  hub_not_followed: [
    "2fc7ca6e",
    "{which}不在线（{when}）：那台电脑可能睡着了，或者关了。在 {other} 找到一个同一网络的中枢，但没有跟过去（{why}），等着也没有用。如果它是你的：先在你的另一台电脑上执行 batolin device rejoin，允许这台重新加入，再到这里执行 batolin device join --lan <address> --rejoin",
  ],
  notice_put_away: ["2ffb0b3e", "{time} 在页面上收起过：{text}"],
  notice_put_away_advice: ["29e5c715", "{time} 在页面上收起过：{text}。{advice}"],
  hub_restored: [
    "a2ca993c",
    "{which}从备份恢复过（{time} 看到的）。备份之后在它上面改过的（吊销电脑、改规则、共享或删除 line），可能要再做一遍",
  ],
  hub_no_backup: [
    "102b3a24",
    "局域网中枢从来没有备份过：这台电脑要是没了，每台电脑都得加入一个新的网络。执行 batolin hub backup <file>，把文件放在另一台电脑上",
  ],
  hub_backup_of_no_use: [
    "e9f2c207",
    "局域网中枢上次备份之后换过证书：这台电脑要是没了，那份备份还能恢复出账号、line 和规则，但每台电脑都要重新加入。执行 batolin hub backup <file>，把文件放在另一台电脑上",
  ],
  hub_backup_old: [
    "c7d90908",
    "局域网中枢上次备份是 {time}：这台电脑要是没了，那以后改的也就没了。执行 batolin hub backup <file>，把文件放在另一台电脑上",
  ],
  hub_offline_long: [
    "7fb353fd",
    "{which}不在线（{when}）：那台电脑可能睡着了，或者关了。如果中枢这期间移交走了：先在你的另一台电脑上执行 batolin device rejoin，允许这台重新加入，再到这里执行 batolin device join --lan <address> --rejoin",
  ],
  never_connected: ["e18fd013", "还从来没有连上过"],
  last_connected: ["92d79e1e", "上次连上是 {time}"],
  proposals_wait: ["edc05589", "有 {n} 件事在等你确认：batolin confirm"],
  proposals_expire: ["dfb2113e", "{waiting}（提案会过期，过期后要由提出的人重新提）"],
  user_reset: [
    "16286bdf",
    "管理员的确认密钥在中枢那台电脑上重设过（{time}）。不是你做的话，去看看那台电脑",
  ],

  hub_unchecked: [
    "9b9d4e7d",
    "这台电脑上有局域网中枢，在你自己的终端里执行 batolin doctor 时才检查它",
  ],
  hub_not_answering: [
    "cee6ea93",
    "局域网中枢没有回应（pid {pid}）：进程还在，在忙或者卡住了。一直这样的话，先 batolin hub stop，再 batolin hub start（日志：{path}）",
  ],
  hub_left_running: [
    "20ca957e",
    "这里的局域网中枢正在运行：{what}。不要它的话，先 batolin hub stop，再 batolin hub remove",
  ],
  hub_left_enabled: [
    "e807b6ed",
    "这里的局域网中枢启用着，但没有启动：{what}。不要它的话：batolin hub remove",
  ],
  hub_not_running: [
    "953444aa",
    "这台电脑上的局域网中枢启用着，却没有在运行：batolin hub start（日志：{path}）",
  ],
  hub_handed_over: [
    "bd586b55",
    "移交走的局域网中枢还留在这里：它现在只负责告诉还没跟过去的电脑网络搬到了哪里。等每台电脑都跟过去之后，执行 batolin hub remove 清掉它",
  ],
  hub_handed_over_done: [
    "d3ee9dd9",
    "移交走的局域网中枢还留在这里，每台电脑都已经跟过去了，不再需要它。执行 batolin hub remove 清掉它",
  ],
  hub_says: ["aac1d036", "局域网中枢：{what}"],
  hub_same_user: [
    "2b20ffe7",
    "这个系统用户名下的会话，不用你确认就能直接改局域网中枢的数据：数据也归这个系统用户。建议另建一个系统用户，专门跑中枢",
  ],
  hub_idle_sleep: ["f27cfb5f", "中枢没能让系统在闲置时不睡：{why}"],
  no_passphrase_yet: [
    "3450c17e",
    "你在这台电脑上还没有设 batolin 口令。加你的第二台电脑、参加别的 line、共享自己的 line，都要用它。在自己的终端里执行：batolin device passphrase",
  ],
  hub_listen_lost: [
    "818f9a02",
    "别的电脑现在连不上中枢：它的局域网地址 {address}（用 --listen 给的）已经不是这台电脑的了，现在只用 127.0.0.1。换一个地址：batolin hub start --listen <address>",
  ],
  hub_address_lost: [
    "432601a1",
    "别的电脑现在连不上中枢：它在 {interface} 上的局域网地址 {address} 没有了，或者不能再用，现在只用 127.0.0.1。换一个地址：batolin hub start --listen <address>",
  ],
  its_interface: ["5065b8e9", "它的网卡"],
  mdns_unavailable: ["108a93b9", "这里用不了 mDNS，没有检查是不是有两个中枢在用同一个网络"],
  hub_twice: [
    "7963d710",
    "有 {n} 个中枢都说自己是这个网络（证书 {list}）：可能是恢复备份之后旧的又开了，也可能网络分成了两半。停掉不该运行的那个",
  ],

  probe_timeout: ["6c646c63", "--timeout 只能写整数秒"],
  probe_yes: ["633b1f48", "不在终端里执行时，--probe 要加上 --yes"],
  probe_ask: [
    "9cf20909",
    "会用掉一点你的额度：doctor --probe 要启动一个测试用的 Claude Code 会话。继续吗？",
  ],
  probe_not_run: ["93ace7db", "没有测试"],
  probe_passed: [
    "084730fe",
    'Claude Code {version} 测试通过："priority":"later" 会等到这一轮结束。已经记下',
  ],
  probe_not_supported: [
    "2af8273e",
    'Claude Code {version} 不支持："priority":"later" 不会等到这一轮结束（{why}）。什么都没有记',
  ],
  probe_failed: ["e19d3dc3", "测试在 {step} 这一步失败：{why}。什么都没有记"],
  probe_failed_on: [
    "19b0e06f",
    "Claude Code {version} 的测试在 {step} 这一步失败：{why}。什么都没有记",
  ],
  probe_removed: ["760a6bfe", "清掉了以前测试留下的会话：{name}"],
  probe_interrupted: ["d512d96e", "已中断"],
  probe_out_of_time: ["a9b175f5", "超过了测试的时限"],
  probe_no_version: ["87062ebe", "读不出 Claude Code 的版本"],
  probe_not_cleaned: ["4663a017", "测试会话没有清理掉：{why}"],
  probe_not_recorded: ["9bae4537", "没能记下这个版本：{why}"],
  ps_failed: ["68595459", "ps 执行失败"],

  hub_may_wait: [
    "995bcfce",
    "{off}。它之前说过，有人用它的钥匙另做了一个中枢，所以也可能是在等人回答：到中枢那台电脑上执行 batolin hub superseded",
  ],
  hub_other_works: [
    "1a5d5c12",
    "有人用这个中枢的钥匙另做了一个同一网络的中枢（证书 {code}，在 {origin}）：这一个照常工作。它是不是你恢复的，用 batolin hub superseded 回答",
  ],
  hub_other_waits: [
    "31ba2bba",
    "有人用这个中枢的钥匙另做了一个同一网络的中枢（证书 {code}，在 {origin}）：你回答之前，这一个什么都不收。它是不是你恢复的，用 batolin hub superseded 回答",
  ],
  hub_other_not_yours: [
    "19008252",
    "有人用这个中枢的钥匙另做了一个同一网络的中枢（证书 {code}，在 {origin}），你说过不是你的：有人手里有这个中枢的备份。在管理员的一台电脑上执行 batolin hub rekey，给它换一张新证书",
  ],
};

export const doctorWords = (language: Language) => speaker(en, zh, language);
