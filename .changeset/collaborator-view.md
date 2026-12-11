---
"@fluxvita/batolin": patch
---

The cloud gives each device its user's view of a line (`sync.pull`): `view`, `owner` and `collaborators` on a line's first page; each name with its `user`, another user's names only where `open` lets this user see them, and without their device. A collaborator's devices get their view of the rules (version, limits, their own grant, the `open` entries naming them), not the owner's rules, and may now take part in the line. An identity provider's id is recorded with its kind, issuer and (Feishu, OIDC) client id when first used; the cloud does not start if the configuration no longer matches.
