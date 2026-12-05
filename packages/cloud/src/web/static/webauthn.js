// batolin: registering a passkey from the cloud's own page (5.10). Served from the cloud, never
// inline; it only moves bytes between the page's server and the browser's WebAuthn API.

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
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  const register = async (form) => {
    const field = form.querySelector("[name=reset_code]");
    const code = field?.value ? { reset_code: field.value } : {};
    const o = await post("/passkeys/register/options", code);
    const publicKey = {
      ...o,
      challenge: decode(o.challenge),
      user: { ...o.user, id: decode(o.user.id) },
      excludeCredentials: o.excludeCredentials.map((c) => ({ ...c, id: decode(c.id) })),
    };
    const cred = await navigator.credentials.create({ publicKey });
    const r = cred.response;
    await post("/passkeys/register", {
      ...code,
      response: {
        id: cred.id,
        rawId: encode(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: encode(r.clientDataJSON),
          attestationObject: encode(r.attestationObject),
          transports: r.getTransports ? r.getTransports() : [],
        },
        clientExtensionResults: cred.getClientExtensionResults(),
        authenticatorAttachment: cred.authenticatorAttachment || undefined,
      },
    });
    location.reload();
  };
  document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("register-passkey");
    if (!form) return;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const out = document.getElementById("passkey-status");
      register(form).catch((err) => {
        out.textContent = `Registration failed: ${err.message}`;
      });
    });
  });
})();
