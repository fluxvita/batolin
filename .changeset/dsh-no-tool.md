---
"@fluxvita/batolin": patch
---

A dsh session that has no batolin tool is no longer made a seat by its title. dsh's Chat mode, from 0.3.0-rc.3 on, offers only web search and fetching: such a session got messages and could not answer, and who sent them waited for nothing. `batolin status` now says why it is no seat, and to use Standard mode. A seat whose session loses the tool keeps its messages waiting and says so; another session that joins it can take it over after 3 minutes.
