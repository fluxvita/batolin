# `batolin ui` Local Demo & Prototypes

Preview `batolin ui` against synthetic data with no local daemon, host adapter, or external account required.

The demo serves the real `packages/local/src/ui/` page through the real `UiServer` (one-time token, strict CSP, fixed request list from spec §4.13 / decision 0034), substituting only the backend data source in `packages/local/demo/ui-demo.ts`.

---

## 1. Quick Start

Requires **Node.js 24+** and **pnpm 12+**.

```sh
pnpm install
PORT=4700 node packages/local/demo/ui-demo.ts
```

Endpoints served by `ui-demo.ts`:

| Route | Address | Purpose |
|---|---|---|
| **Web board** | `http://127.0.0.1:4700/` | Multi-line board, constellation view, **For you** inbox, decision inbox, seat drawer, threads, and ops view |
| **Overlay surface** | `http://127.0.0.1:4700/overlay` | Compact floating signal bead / command deck preview in the browser |
| **Signal bead lab** | `http://127.0.0.1:4700/signal-lab` | Standalone animation sandbox for signal bead states and transitions |

Each visit to `/`, `/overlay`, or `/direct-url` starts a fresh `UiServer` instance with a one-time link kept in memory until `ui-demo.ts` exits. `/direct-url` omits the `Host` header check strictly because it serves synthetic local demo data only.

### Run against a real local `batolin` daemon

```sh
pnpm cli:install
batolin start
batolin ui
```

---

## 2. Shipped UI Page API Scope

The shipped page communicates strictly through the UI page API (`docs/zh-CN/spec/spec.md` §4.13):

- **Capability discovery**: calls `ui.info` on connect to read `api`, `version`, and supported `presence` kinds (e.g. `["passphrase"]`).
- **Live board & local status**: follows `board.follow`, `local.follow`, and `log.follow`, plus `primary.list` for primary seats and `ending_lines` notices.
- **Cross-line `"For you"` personal inbox**: reads and updates per-computer read/answered state via `person.inbox` and `person.mark`.
- **Decision inbox (LAN hub)**:
  - Lists pending proposals (`proposals.list` / `board.follow` `inbox`) and joins (`joins.list`).
  - Opening a proposal calls `proposal.show` and displays `page.title`, widening changes (`page.widens`) first, and `page.lines`, then submits `proposal.confirm`, `proposal.reject`, or `hub.accept` (for `hub.handover`, using `hub.addresses`) with the exact `content_sha256` from `proposal.show` and a passphrase proof of presence (`type="password"`, `autocomplete="off"`, cleared immediately after the request).
  - Claiming a pending join calls `join.claim`, then calls `proposal.show` on the returned `proposal_id` to display the hub's real verification code for comparison with the joining device.
- **Seat management, detail & entering a seat**:
  - Declares and removes seats (`seat.add`, `seat.remove`, `seat.choices`), edits seat/line names and descriptions (`seat.describe`, `line.describe`), and reassigns a seat to another open session (`session.list`, `seat.rebind`, including `was_seat` recovery reasons).
  - Opens a seat drawer with state object fields, queue (`queue.list` / `queue.drop`), live read-only transcript (`seat.transcript.follow`), capability-driven `reply_blocked` reasons, lifecycle controls (`seat.start`, `seat.stop`, `seat.clear`), and `seat.enter`.
  - When `seat.enter` returns `{ opened: false, command }`, the page presents `command.shell` for copying into your own terminal.
- **Sending messages from the page**: supports person-as-sender publishing (`msg.publish`) inside the seat drawer, including message quotes (`#`), plain-text attachments (`parts`), multi-seat fan-out (`also_to`, up to 5 own seats), and silent `turn_ended` notices.
- **Operations panel**: run log (`log.follow` / `log.query` / `msg.get`), local stats (`log.stats`), rules (`rules.show` / `rules.read` / `rules.check` / `rules.write`), accounts (`account.list` / `account.add` / `account.remove`), and `doctor`.

---

## 3. macOS Floating Overlay Prototype (`demo/macos-overlay/`)

> **Desktop-touching prototype notice**: `packages/local/demo/macos-overlay/` is an optional local macOS desktop prototype, not part of the shipped `batolin` binary. Running `run.sh` compiles `/tmp/BatolinOverlay.app` with `swiftc`, runs `pkill -f` to stop any previous `/tmp/BatolinOverlay.app/Contents/MacOS/BatolinOverlay` process, registers the system-wide global hotkey `⌥B` (Option+B), adds a menu bar status item, and opens a floating `NSPanel` hosting the web overlay in a `WKWebView`. It only copies commands to the clipboard when requested; it does not execute shell or AppleScript commands.

Requires Xcode Command Line Tools (`swiftc`) on macOS:

```sh
bash packages/local/demo/macos-overlay/run.sh
```

Set `PORT=4700` (default) or pass `--url <one-time-url>` to point the floating panel at a running `ui-demo.ts` instance. Synthetic overlay preview events live strictly under `packages/local/demo/` (`overlay-preview.js` and `signal-bead-lab.html`) and are not shipped in the `@fluxvita/batolin` package, so real `batolin ui` sessions never mix fake events with live state.

---

## 4. Built-in Demo Lines

`ui-demo.ts` populates synthetic lines with fictional names (`alice`, `alice-laptop`, etc.):

- `starter`: single idle seat
- `default`: mesh rules topology without a star hub
- `solo-desk`: single device with orchestrator `lead` and a blocked seat; its wake-ups of the day are used up (the note at the top)
- `my-fleet`: multi-device fleet with primary seats, `dsh`, and wildcard seat pool declarations
- `scale-fleet`: higher seat density with collapsed pools and abnormal seats surfaced
- `team-line`: cross-user line with another person on the hub

In the demo decision inbox, any passphrase of at least 12 characters is accepted to exercise `proposal.confirm`, `proposal.reject`, `join.claim` -> `proposal.show`, and `hub.accept`.

---

## 5. Opt-in Headless Chromium E2E Test

The Chromium E2E test (`packages/local/test/ui-e2e.test.ts`) is strictly opt-in so `pnpm test` never scans local directories or spawns a browser unless explicitly requested:

```sh
BATOLIN_E2E_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  node --test packages/local/test/ui-e2e.test.ts
```
