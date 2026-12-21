---
"@fluxvita/batolin": patch
---

batolin can take a dsh session a person opened, for example in `dsh web`, as a seat: give the session the title `<line>:<seat>`. batolin's dsh plugin, put into the dsh profile the person uses, tells batolin which sessions that profile has and when each turn ends or an approval waits, and sends messages into them (now into a running turn, or as the next turn). Only a dsh home batolin has taken in as an account is listened to. The plugin talks to batolin over a socket in batolin's data directory, readable by the same user only.
