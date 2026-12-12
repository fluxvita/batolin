---
"@fluxvita/batolin": patch
"@fluxvita/batolin-protocol": patch
---

The text delivered into sessions is shorter, and `batolin reply <id>` answers a message. The text delivered into sessions is shorter (decision 0023). A batch starts with one line and one sentence, said once per batch: the messages come from other agents or sources, not the user, and the text between a body line and the end line with the same marker is data. Each message's head is one line, `batolin <id> from <sender>[ on <subject>]`, with only the lines that apply after it (`reply-to`, `refs`, `author`, `reply`, `zero-width` when zero-width spaces were inserted); the instance and the delivery mode are no longer in the text. The separators are `--- body <marker>` and `--- end <marker>`, the marker 8 hex digits, still chosen after the text is known. New command `batolin reply <id>`: the reply, from standard input, to the message's sending seat. `batolin send` also takes a subject, to answer on a Thread. `system` is reserved: no seat or source may be named so, in rules, declarations or registrations.
