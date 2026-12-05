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
  // Options from `optionsPath`, a credential made by the browser, sent to `path`: the server's
  // answer (a first passkey is recorded; a further one is proposed, to confirm next).
  const create = async (optionsPath, path, extra) => {
    const o = await post(optionsPath, extra);
    const publicKey = {
      ...o,
      challenge: decode(o.challenge),
      user: { ...o.user, id: decode(o.user.id) },
      excludeCredentials: o.excludeCredentials.map((c) => ({ ...c, id: decode(c.id) })),
    };
    const cred = await navigator.credentials.create({ publicKey });
    const r = cred.response;
    return post(path, {
      ...extra,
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
  };
  const register = async (form) => {
    const field = form.querySelector("[name=reset_code]");
    const code = field?.value ? { reset_code: field.value } : {};
    await create("/passkeys/register/options", "/passkeys/register", code);
    location.reload();
  };
  const add = async () => {
    const j = await create("/passkeys/add/options", "/passkeys/add", {});
    // On to the proposal's confirmation, with one of the passkeys already recorded.
    location.assign(j.confirm_url);
  };
  const on = (id, run, failed) => {
    const form = document.getElementById(id);
    if (!form) return;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const out = document.getElementById("passkey-status");
      run(form).catch((err) => {
        out.textContent = `${failed}: ${err.message}`;
      });
    });
  };
  document.addEventListener("DOMContentLoaded", () => {
    on("register-passkey", register, "Registration failed");
    on("add-passkey", add, "Adding failed");
  });
})();
