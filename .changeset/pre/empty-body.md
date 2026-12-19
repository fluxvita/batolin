---
"@fluxvita/batolin": patch
---

`batolin send` and `batolin reply` refuse a message whose body on standard input is empty, or only white space: they exit with a usage error (2) saying so, and send nothing. Such a message was most often a command that went wrong in the shell, and it told whoever got it nothing.
