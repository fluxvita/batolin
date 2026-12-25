---
"@fluxvita/batolin": minor
---

Groundwork: `batolin mcp` can also be set up in a host's own configuration, by you. Its tool then has `join` and `leave` too. For now only sessions in Claude Code can send with it, and they can do the same by running `batolin` commands. In a program batolin does not know, it cannot tell which session calls: there a session can see the seats and read how to use batolin, and nothing is sent.

- It never acts as you: it takes nothing of who it is from its environment, and changes no rules or configuration.
- `batolin guide skill` prints batolin's skill, to put in place yourself. The skill is the same for a session with the tool and one that runs commands.
