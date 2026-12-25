---
"@fluxvita/batolin": minor
---

A message you write to a seat can quote what another seat or a source said, carry text files, and say which other seats you wrote it to. The session sees each quote and file apart from your own words, under a line of batolin's that says whose they are, and is told that they are not yours. A quote is at most 2 KiB, a file 64 KiB, all of them 128 KiB. For now this is there for the page and for programs that use the local protocol (`msg.publish`: `parts`, `also_to`); the command line has no option for it.

An earlier batolin would leave the quotes and files out without a word, so such a message is not sent through one: you are told which computer to upgrade.
