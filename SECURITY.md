# Security policy

## Reporting a vulnerability

Report security issues privately through the repository's private vulnerability reporting (on GitHub: the **Security** tab, then **Report a vulnerability**). Do not open a public issue, discussion or pull request for a vulnerability.

Include what you found, how to reproduce it, the affected version or commit, and the impact you expect. We will acknowledge the report, keep you informed while we work on a fix, and credit you in the advisory unless you prefer not to be named.

## Supported versions

batolin has no release yet. Once it has, security fixes will go into a new release of the latest minor version only.

## Scope

The specification states which limits are boundaries (they hold against a party that tries to get around them) and which are guardrails (they stop an agent that misbehaves without intent): see section 8 of [`docs/zh-CN/spec/spec.md`](docs/zh-CN/spec/spec.md). For example, within one operating-system user on one device there is no security boundary: a process of that user that reads or changes batolin's local files is documented behavior, not a vulnerability.
