---
"@fluxvita/batolin": patch
---

Groundwork: commands to invite collaborators to a line on the cloud, list them and remove them. Commands for the collaborators of a line on the cloud, for operators: `batolin invite create <line> --prefix <prefix> [--bind <user>] [--expires <12h|7d>]` submits an invitation to confirm on the cloud's page (its link is shown there once, never by the command line); `batolin collaborator ls [<line>]` lists the collaborators (all of them for the line's owner, yourself for a collaborator); `batolin collaborator rm <line> <user>` removes one, and `batolin line leave <line>` is how a collaborator leaves. They wait for the confirmation as `batolin rules push` does. The local protocol gains `collaborator.list`, and `cloud.propose` takes `invite.create` and `collaborator.remove`.
