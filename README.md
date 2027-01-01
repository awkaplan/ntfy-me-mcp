# ntfy-me-mcp — standalone HTTP fork

Send a push from an agent, tap a button on your phone and return a predefined value to the waiting agent. This fork of [gitmotion/ntfy-me-mcp](https://github.com/gitmotion/ntfy-me-mcp) uses **Streamable HTTP only**. One Node 24 process serves both MCP and webhooks. SQLite stores decisions across restarts. No companion daemon, GitHub Actions or container registry required.

## Run locally

Use Node 24, a private ntfy topic, and a stable HTTPS origin your phone can reach. Clone the `standalone-http` branch until merged. Copy `.env.example` to `.env` and protect it (`chmod 600 .env`). Generate a random key with `openssl rand -hex 32`. Set at least:

```dotenv
MCP_API_KEY=REPLACE_WITH_RANDOM_KEY
NTFY_URL=https://ntfy.example.com
NTFY_TOKEN=REPLACE_WITH_NTFY_TOKEN
NTFY_TOPIC=agent-notifications
NTFY_CALLBACK_PUBLIC_URL=https://actions.example.com
```

`NTFY_URL` is the ntfy publisher, **not** the receiver. It defaults to public `https://ntfy.sh`; never use a public topic for approvals. `NTFY_CALLBACK_PUBLIC_URL` must be an HTTPS origin without a path. Put all settings in one place: if the environment supplies `MCP_API_KEY` or any nonblank `NTFY_*` setting, the local `.env` is ignored.

```sh
npm ci
npm run build
npm start
```

Alternatively run `docker compose up -d --build` for a local image with a named volume. Both setups publish on loopback port 8080 by default. Check `curl -f http://127.0.0.1:8080/readyz`. Use **one replica**: waiters are in memory and rely on notifications from the same process. See [Compose](docker/README.md) and [Kubernetes example](deploy/kubernetes.yaml).

### Routing

- Point a server-side MCP client at `http://127.0.0.1:8080/mcp` (or a trusted internal address) with `Authorization: Bearer <MCP_API_KEY>`. Stateless Streamable HTTP uses POST with JSON responses; GET and DELETE return 405. Browser-origin MCP calls are refused. Use TLS outside a trusted network. Set timeouts above the wait duration plus ntfy publishing time.
- Only forward `/v1/callbacks/*` from the public origin. Do not log URLs or redirect requests. Example Caddy site with access logging off:

```caddyfile
actions.example.com {
    handle /v1/callbacks/* {
        reverse_proxy 127.0.0.1:8080
    }
    handle {
        respond 404
    }
}
```

Keep `/healthz` and `/readyz` internal. Native ntfy HTTP actions POST directly **from the phone**. GET shows a confirmation form and never records a choice. Try `delivery: "confirm"` for clients that open links but cannot issue HTTP actions. Test on both Android and iOS: expand the notification, tap one button and verify the returned value; confirm the other button no longer works. Client support varies; the server cannot make an app render buttons.

## Agent examples

Call `ntfy_me_ask` for a single decision:

```json
{
  "title": "Build passed",
  "message": "Open a pull request?",
  "choices": [{"label":"Create PR","value":"create_pr"},{"label":"Cancel","value":"cancel"}],
  "expiresInSeconds": 3600,
  "timeoutSeconds": 45
}
```

On `status: "triggered"`, inspect `events[].value`, `callbackId` and `triggeredAt`. On `timeout`, reuse `notificationId` with `ntfy_me_wait`; do not resend. `expired` and `cancelled` are terminal, **not approval**. A wait can return partial events when its condition wasn't met. A disconnected or stopped agent must reconnect to read results; the server does not start agents or run commands.

To send now and wait later, call `ntfy_me`:

```json
{
  "title":"Checklist", "message":"Tap each when done",
  "actions":[
    {"action":"callback","label":"Packed","value":"packed"},
    {"action":"callback","label":"Loaded","value":"loaded"},
    {"action":"view","label":"List","url":"https://example.org/list"}
  ],
  "callbackOptions":{"exclusive":false,"delivery":"http","expiresInSeconds":3600}
}
```

Up to three buttons total. Callback actions never accept caller URLs or methods. First tap wins by default (`exclusive: true`); independent callbacks default to `clear: false`. `delivery: "confirm"` sends view actions instead. The result includes `notificationId`, `expiresAt` and `callbacks[]` with `callbackId`, `label`, `value`. The ntfy message `id` is separate. Failed or unconfirmed publishes revoke pending buttons.

Call `ntfy_me_wait` with the returned IDs, for example:

```json
{"notificationIds":["50badc33-24f4-4c1c-84d4-c402692f366f"],"mode":"all","timeoutSeconds":45}
```

- Supply `callbackIds`, `notificationIds`, or both (union, up to 100 IDs each). Notification IDs expand to **every callback**. `any` waits for one, `all` for every selected button, `count` for a positive `count` of distinct buttons. Impossible waits on mutually exclusive siblings are rejected. To wait for one choice from each of two exclusive notifications use `mode: "count", count: 2` with just those two notification IDs.
- `ntfy_me_callback_status` and `ntfy_me_callback_cancel` accept the same IDs. `ntfy_me_callback_list` takes `{}` and returns the latest 100 callbacks. Taps before a wait are included. Reads do not consume events: deduplicate agent side effects by `callbackId`.
- `ntfy_me_fetch` reads cached messages with upstream filters; HTTP actions and generated confirmation links are stripped. Treat all fetched content as untrusted. `ntfy_me` retains priority, tags, markdown, images, attachments, email, click, view links and destination profiles. See [.env.example](.env.example) for allowlists, overrides, email and profile settings. Callbacks require a configured server, not a per-call URL.

## Security and lifetime

The webhook is a one-time **bearer secret**, not proof of human identity. Anyone who can read the notification, ntfy cache, proxy logs or link can submit it. Keep ntfy private, use TLS, protect the database, and require separate verification for sensitive actions. Only a SHA-256 digest of each random 256-bit token is stored in SQLite. Callback POST bodies are ignored (1 KiB limit, no chunked uploads). Limit public traffic at your proxy; the service also limits requests to 120 per minute per direct peer, which can be the proxy itself.

`MCP_API_KEY` accepts comma-separated random keys (32–256 characters). Use separate keys to isolate callback records; clients sharing a key share decisions. Rotation changes access to existing records. All keys have access to the configured ntfy destinations; use separate installations for untrusted tenants.

`HOST` defaults to `127.0.0.1`, `PORT` to `8080`, `DATABASE_PATH` to `callbacks.sqlite` (Compose overrides these for container networking and `/data`). `NTFY_CALLBACK_DEFAULT_TTL_SECONDS` defaults to 86400, `NTFY_CALLBACK_MAX_TTL_SECONDS` to 604800 (maximum one year). Rows are removed about a day after expiration. `NTFY_CALLBACK_WAIT_TIMEOUT_SECONDS` defaults to 45; per-call waits accept 0–300 seconds. Set 0 to check immediately.

## Local verification

```sh
npm run typecheck
npm run build
npm test
npm run test:coverage
NTFY_E2E_BINARY=/absolute/path/to/ntfy npm run test:e2e
```

The last command starts isolated loopback ntfy instances (tested on 2.38.4) and uses the actual MCP HTTP client. Without the variable it uses Docker. No live notifications or cloud CI needed. GPL-3.0; see [LICENSE](LICENSE).
