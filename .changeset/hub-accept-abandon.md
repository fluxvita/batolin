---
"@fluxvita/batolin": patch
---

`batolin hub accept --abandon [<proposal_id>]` gives up a hand-over to this machine that stopped half-way, removing what it made here (5.11).
- Before the commit was sent, it is removed outright.
- If the commit was sent and its answer lost: it is removed only once the old hub says the hand-over failed (it unfroze), which is read without sending the commit again. If the old hub cannot be reached, it is removed only when the person confirms the old hub is gone, after the consequence is stated (`--old-hub-gone` off a terminal).
- Once the network is this machine's, it is refused.

`batolin hub status`, and `hub accept` when it refuses, give the next step at each stage. A hand-over's target device can read that proposal in any state.
