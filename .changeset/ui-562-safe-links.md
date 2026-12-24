---
"@fluxvita/batolin": patch
---

Links written by a session in `batolin ui` now show their full hostname and ask before opening. Only `https` addresses up to 2048 characters with no username or password and a public dotted hostname (rejecting IP literals, `localhost`, `.local`, and `.internal`) are clickable; non-ASCII hostnames are displayed as punycode and everything else stays plain text. Clicking a link opens an in-page confirmation showing the full address and the seat that wrote it, with options to open in a new tab (`noopener`, `noreferrer`) or copy, without fetching previews; links from other users' seats and confirmation sheets stay plain text.
