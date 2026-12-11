// batolin: confirming or refusing a proposal on the cloud's own page (5.10). Served from the
// cloud, never inline; it only moves bytes between the page's server and the browser's WebAuthn
// API.

(() => {
  const decode = (s) => {
    const b = atob(
      s
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        .padEnd(Math.ceil(s.length / 4) * 4, "="),
    );
    return Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer;
  };
  const encode = (buf) =>
    btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  const post = async (path, body) => {
    const r = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || j.error || `HTTP ${r.status}`);
    return j;
  };
  const confirm = async (id) => {
    const o = await post(`/confirm/${id}/options`, {});
    const publicKey = {
      ...o,
      challenge: decode(o.challenge),
      allowCredentials: o.allowCredentials.map((c) => ({ ...c, id: decode(c.id) })),
    };
    const cred = await navigator.credentials.get({ publicKey });
    const r = cred.response;
    return post(`/confirm/${id}`, {
      response: {
        id: cred.id,
        rawId: encode(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: encode(r.clientDataJSON),
          authenticatorData: encode(r.authenticatorData),
          signature: encode(r.signature),
          userHandle: r.userHandle ? encode(r.userHandle) : undefined,
        },
        clientExtensionResults: cred.getClientExtensionResults(),
        authenticatorAttachment: cred.authenticatorAttachment || undefined,
      },
    });
  };
  document.addEventListener("DOMContentLoaded", () => {
    const box = document.getElementById("proposal-actions");
    if (!box) return;
    const id = box.dataset.proposal;
    const out = document.getElementById("proposal-status");
    const done = (text) => {
      box.remove();
      out.textContent = text;
    };
    // A join key comes back in the answer once: shown here, kept nowhere (no storage, no URL).
    const showKey = (key) => {
      done("Confirmed. Your join key, shown this once; copy it now:");
      const code = document.createElement("code");
      code.id = "join-key";
      code.textContent = key;
      out.after(code);
    };
    // An invitation link likewise: shown once, here only.
    const showLink = (url) => {
      done("Confirmed. The invitation link, shown this once; give it to the person you invite:");
      const code = document.createElement("code");
      code.id = "invite-url";
      code.textContent = url;
      out.after(code);
    };
    document.getElementById("confirm-proposal")?.addEventListener("click", () => {
      confirm(id)
        .then((j) =>
          j.join_key
            ? showKey(j.join_key)
            : j.invite_url
              ? showLink(j.invite_url)
              : done("Confirmed. It is done."),
        )
        .catch((err) => {
          out.textContent = `Not confirmed: ${err.message}`;
        });
    });
    document.getElementById("reject-proposal")?.addEventListener("click", () => {
      post(`/confirm/${id}/reject`, {})
        .then(() => done("Refused. Nothing was done."))
        .catch((err) => {
          out.textContent = `Not refused: ${err.message}`;
        });
    });
  });
})();
