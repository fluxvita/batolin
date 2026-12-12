---
"@fluxvita/batolin": patch
---

Groundwork: on the cloud, each device gets its own user's view of a shared line. The cloud gives each device its user's view of a line (`sync.pull`): `view`, `owner` and `collaborators` on a line's first page; each name with its `user`, another user's names without their device (the owner sees every name, a collaborator their own and those `open` lets them see). A collaborator's devices get their view of the rules (version, the limits' numbers, their own grant, the `open` entries naming them), not the owner's rules, and may now take part in the line. An identity provider's id is recorded with its kind, issuer and (Feishu, OIDC) client id when first used; the cloud does not start if the configuration no longer matches, or if an id was used and never recorded. A device takes names without their device and with their user, and treats rules at a version it does not act on (3, for now) as not supported, keeping the last good ones.
