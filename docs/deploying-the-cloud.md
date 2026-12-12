# Deploying the cloud

How to run batolin's cloud process (the control plane and the relay, specification chapter 5) on one machine. This is an operations guide, not part of the specification: the behavior is defined in [`zh-CN/spec/`](zh-CN/spec/spec.md), and why the cloud stores and lays out its data as it does is in decision [0009](zh-CN/process/decisions/0009-cloud-storage-and-layout.md).

All names below are placeholders: `<CLOUD_HOST>` is the host name people and devices reach the cloud at, and `<…>` marks anything else to fill in.

## What it takes

- A machine reachable from the internet on ports 443 (the cloud) and 80 (certificate issuance, if the proxy gets certificates itself), with Node.js 24 or later, git and pnpm.
- A DNS name `<CLOUD_HOST>` pointing at it. Passkeys are bound to this name: changing it later voids every passkey registered with the cloud (specification 5.1).
- A TLS certificate for it, obtained by the reverse proxy (below).
- At least one identity provider application: GitHub, Feishu, or any OpenID Connect provider.

## Install

There is no packaged release yet: the cloud runs from a checkout.

```sh
git clone <repository> /opt/batolin
cd /opt/batolin
git checkout <commit or tag>
pnpm install --frozen-lockfile
```

The process is started with `node packages/cloud/src/main.ts --config <file>` (the `start` script of `packages/cloud`). It runs until SIGINT or SIGTERM and writes its log to standard error.

## Configuration

A JSON file, checked strictly: an unknown key, a wrong type or a missing required key stops the process at start, naming the place in the file.

```json
{
  "version": 1,
  "data_dir": "/var/lib/batolin-cloud",
  "listen": { "host": "127.0.0.1", "port": 8080 },
  "origin": "https://<CLOUD_HOST>",
  "client_ip_header": "x-forwarded-for",
  "providers": [
    { "id": "github", "kind": "github", "client_id": "<GITHUB_CLIENT_ID>", "client_secret_env": "BATOLIN_GITHUB_SECRET" },
    { "id": "feishu", "kind": "feishu", "client_id": "<FEISHU_APP_ID>", "client_secret_env": "BATOLIN_FEISHU_SECRET" }
  ],
  "admission": [
    { "provider": "github", "account": "<GITHUB_NUMERIC_ID>" },
    { "provider": "feishu", "tenant": "<FEISHU_TENANT_KEY>" }
  ]
}
```

| Key | Meaning |
|---|---|
| `version` | `1`. |
| `data_dir` | Absolute path of the cloud's data directory (`control.db`, `relay.db`, the lock). Made at the first start with mode 0700; checked like a device's data directory. One cloud process per data directory. |
| `listen` | `host` must be a loopback address (`127.0.0.1` or `::1`): the process speaks plain HTTP only, and TLS is the reverse proxy's. `port`: the port the proxy forwards to. |
| `origin` | The address browsers and devices use: `https://<CLOUD_HOST>`, with no path. It is the WebAuthn relying party, and the address proofs and tokens are checked against. |
| `client_ip_header` | Behind a reverse proxy: the request header that carries the client's address (the last value is taken). Without it every request seems to come from the proxy, and the per-address limits become global (the process warns at start). Trust it only when the proxy always sets it. |
| `providers` | The identity providers, each `{id, kind, client_id, client_secret_env}`. `id` is `[a-z0-9_-]{1,32}` and appears in the login addresses. `kind` is `github`, `feishu` or `oidc`. An `oidc` provider also has `issuer` (its discovery document is at `<issuer>/.well-known/openid-configuration`) and optionally `org_claim` (the ID token claim listing the user's organisations). GitHub's and Feishu's issuers are fixed and need not be written. |
| `admission` | Who may log in (specification 5.1, 5.10): entries `{provider, account}`, `{provider, org}` (GitHub organisation id, or the OIDC `org_claim` value), `{provider, tenant}` (Feishu `tenant_key`), or `{email, provider?}` (only matched when the provider says the email is verified; Feishu never does). Without this key anyone a provider knows may log in, and the process warns at start; `[]` lets no one in. Changes take effect at once, without a restart; a list that stops being valid lets no one in, and is logged. |

Client secrets are never in the file: `client_secret_env` names the environment variable holding each one, and the process refuses to start if one is not set.

### Accounts for the admission list

- **GitHub**: the numeric user id, not the login name, which can change. `gh api /users/<login> --jq .id` prints it.
- **Feishu**: `tenant_key:open_id`. These are not known beforehand: log in once, and the refusal page shows the account; add it (or the `tenant`) to the list and log in again. The cloud's log records the refused account too.
- **OIDC**: the provider's `sub`.

## Identity provider applications

The callback address of a provider is `https://<CLOUD_HOST>/login/<id>/callback`, where `<id>` is the provider's `id` in the configuration.

- **GitHub**: an **OAuth App** (not a GitHub App, which ignores the scopes asked for). Set the authorization callback URL to `https://<CLOUD_HOST>/login/github/callback`. The cloud asks for `read:user user:email read:org`: `read:org` lets organisation entries of the admission list see private memberships.
- **Feishu**: a custom app with the web app capability, its redirect URL set to `https://<CLOUD_HOST>/login/feishu/callback`. The cloud asks for no scope; it calls the user info API (`/open-apis/authen/v1/user_info`) with the user's access token and needs `open_id`, `tenant_key` and `name` from it; an email, if the app is allowed to read one, is only shown, never taken as verified. Which permissions the app needs for that call, and whether a version must be published before people outside the developers can log in, is set on the Feishu open platform: check them when creating the app.
- **OIDC**: register `https://<CLOUD_HOST>/login/<id>/callback` as a redirect URI; the cloud uses the authorization code flow with PKCE and asks for `openid profile email`.

## Reverse proxy

The proxy terminates TLS for `<CLOUD_HOST>`, forwards everything to the `listen` address, passes WebSocket upgrades (devices connect to `wss://<CLOUD_HOST>/v1/device`), and sets the header named by `client_ip_header`.

There is no need to forward `/healthz`: it is for the machine itself (below). It answers `{"ok":true}` to anyone; asked with a nonce it also answers a MAC that only a process of the same system user, which can read this run's key in the data directory, can check (other processes use it to judge the lock). Nothing in either answer helps someone outside, so forwarding it is harmless, but the example below keeps it off the public address.

With [Caddy](https://caddyserver.com/), which obtains and renews certificates itself and passes upgrades by default:

```
<CLOUD_HOST> {
	respond /healthz 404
	reverse_proxy 127.0.0.1:8080
}
```

Caddy sets `X-Forwarded-For`, matching `"client_ip_header": "x-forwarded-for"`. With another proxy, forward the `Upgrade` and `Connection` headers for `/v1/device`, and keep idle connections open for at least two minutes (the cloud pings each device every 30 seconds).

## Running it as a service

A systemd unit, with the secrets in a file only root can read:

```ini
[Unit]
Description=batolin cloud
After=network-online.target
Wants=network-online.target

[Service]
User=batolin
Group=batolin
WorkingDirectory=/opt/batolin
# BATOLIN_GITHUB_SECRET=<…> and BATOLIN_FEISHU_SECRET=<…>, mode 600, owned by root.
EnvironmentFile=/etc/batolin-cloud/secrets.env
ExecStart=/usr/bin/node packages/cloud/src/main.ts --config /etc/batolin-cloud/config.json
Restart=on-failure
UMask=0077

[Install]
WantedBy=multi-user.target
```

The process makes its files private (umask 077) in any case. Its log goes to the journal: `journalctl -u batolin-cloud`.

## Checking it

On the machine:

```sh
curl -s http://127.0.0.1:8080/healthz        # {"ok":true}
```

From outside:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://<CLOUD_HOST>/healthz   # 404: not forwarded
curl -s -o /dev/null -w '%{http_code}\n' https://<CLOUD_HOST>/login     # 200, listing the providers
```

A device joins with `batolin device join https://<CLOUD_HOST>` (specification 4.13).

## Backups

The data directory holds two SQLite databases in WAL mode, `control.db` (users, passkeys, devices, lines, rules, names, subscriptions, proposals) and `relay.db` (the queues). Do not copy the files of a running process; take consistent snapshots with `VACUUM INTO` and copy them to another machine (decision 0009), for example daily:

```sh
sqlite3 /var/lib/batolin-cloud/control.db "VACUUM INTO '/var/backups/batolin/control-$(date +%F).db'"
sqlite3 /var/lib/batolin-cloud/relay.db "VACUUM INTO '/var/backups/batolin/relay-$(date +%F).db'"
```

The snapshots contain what the cloud keeps of its users, including hashes of tokens and keys: keep them as private as the data directory. To restore, stop the process and put the snapshots in place as `control.db` and `relay.db` in an empty data directory with mode 0700.

## Upgrading

Stop the service, check out the new version, `pnpm install --frozen-lockfile`, start it. The databases are migrated at start; a database newer than the code refuses to start rather than being changed.

The first start after an upgrade that splits `control.db`'s schema into a core part and a web part (decision record 0028) converts the database once: it first writes a copy next to it, `control.db.bak-<time>-<pid>-<random>`, then converts in one transaction; a failure leaves the database as it was and says why. It refuses to convert when two logins give one user identifier (`<provider id>:<account>`, possible if a provider's issuer was changed before provider ids were recorded); the message names them: keep one identity per provider id and account, then start again. Once converted, the database cannot be opened by an earlier version (it stops with an error such as "table collaborators already exists"): to go back, stop the cloud and put the copy in place of `control.db`.

## Administration

When a user has lost every passkey, an administrator resets them on the machine, beside the running process (specification 5.1, 5.10):

```sh
node packages/cloud/src/main.ts reset-passkeys --config /etc/batolin-cloud/config.json --provider <id> --account <account>
```

It prints a one-time reset code to give the user; their pending proposals are cancelled and their devices told.
