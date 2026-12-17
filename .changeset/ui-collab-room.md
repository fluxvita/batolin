---
"@fluxvita/batolin": patch
---

batolin ui opens on a collaboration room (draft decision 0033): the line's messages as tasks, each a thread (`reply_to`), with the parts a task was split into (`refs`) nested under it and the open tasks sharing an agent shown beside it; a person can write to a seat from the page (`msg.publish`, which the local process does not take from a person yet and answers `not_allowed`) and clear a seat's attention (`seat.clear`). The seats as a graph (orchestrator, people, devices, seats) and the run log, rules, accounts and doctor move to the 拓扑 and 开发者 views. `packages/local/demo/ui-demo.ts` serves the page on made-up data.
