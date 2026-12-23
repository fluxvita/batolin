---
"@fluxvita/batolin": patch
---

**A dsh seat starts only in an account you have taken in.** A declared dsh seat that names no account runs in `~/.dsh`. If you never took that in, the seat stops after this upgrade. To start it again, do one of these:
- take the account in: `batolin account add --host dsh`;
- name an account that is taken in, with `DSH_HOME` in the seat's `start.env` in `config.json`.

The seat then starts by itself, in the same session, and gets the messages that waited meanwhile. `batolin doctor` and `batolin status` name such seats and what to do.
- batolin never picks another account for a seat, even when only one is taken in.
- When you take an account out, batolin's seats in it finish the batch that is running and end. Taking out the last dsh account used to cut that batch short.
