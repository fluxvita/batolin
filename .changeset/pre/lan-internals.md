---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

Groundwork: the hub's core (control plane, relay, devices' tokens and connections, proposals) is in this package, under `hub/`, shared by the LAN hub and the public deployment, whose web side stays in the unpublished cloud package (decision 0028).

- **The LAN hub's process** listens with TLS and its own certificate, and takes device connections over `wss`. Its migration chain adds the LAN's accounts (`lan:<name>`) and each device's confirm key in force.
- **Joining** uses a committed check code (`/lan/join/commit`, `/lan/join/reveal`, `join.claim`).
- **Proposals** are confirmed by a confirm key's signature, over a preimage the command line and the hub build with one shared module. Devices sign them for the network (`aud` `lan:<network_id>`).
- **A hand-over** freezes the hub, streams its state with a digest, and commits by signing `hub.moved`; ten minutes without a commit, it unfreezes.
- **`network_id`** is taken in its one spelling only.
- **New local request `cloud.control {operation, params}`** (operators only): it forwards a LAN hub's `join.*` and `proposal.*` operations.
- **A hub process proves it holds its data directory** by challenge and response; an address an earlier version recorded (a token) is still read until 0.3.0.
