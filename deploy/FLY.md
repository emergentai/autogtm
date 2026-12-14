# Running autogtm on Fly.io

One `shared-cpu-1x` 512 MB machine and a 1 GB volume: roughly $4–6 a month. The machine stays on, because the worker sends email and checks inboxes every minute. Check [fly.io/pricing](https://fly.io/pricing) for current rates.

Copy the example config to the repo root (`fly.toml` is git-ignored) and change `app`, `primary_region` and `AUTOGTM_BASE_URL`:

```sh
cp deploy/fly.example.toml fly.toml
```

## 1. Create the app, volume and secrets

```sh
fly apps create autogtm-example
fly volumes create autogtm_data --region yyz --size 1 -y
fly secrets set AUTOGTM_API_KEY="$(node bin/autogtm.js init | sed -n 's/^AUTOGTM_API_KEY=//p')" ANTHROPIC_API_KEY=sk-ant-...
# or, on a Claude subscription instead of an API key: fly secrets set CLAUDE_CODE_OAUTH_TOKEN="<output of claude setup-token>"
fly secrets set AUTOGTM_INBOXES='[{"email":"sam@tryacme.com","password":"abcd efgh ijkl mnop","name":"Sam Lee"}]'
fly deploy --ha=false
```

Keep the API key in your password manager: it signs you in to the dashboard and authenticates the API and MCP.

## 2. Your own address (optional)

```sh
fly certs add gtm.example.com
```

Then add a CNAME `gtm` → `autogtm-example.fly.dev` at your DNS provider, and set `AUTOGTM_BASE_URL` to match. Unsubscribe links use that URL, so set it before your first real send and don't change it while campaigns run.

## 3. Go live

The example config starts in dry run. When the sender details are filled in and you've read the first emails, remove `AUTOGTM_DRY_RUN` from `fly.toml` and `fly deploy`.

## Operating it

- Logs: `fly logs`
- Backup: snapshot the volume (`fly volumes snapshots list`; Fly takes daily snapshots), or copy the database: `fly ssh console -C "node -e \"new (require('node:sqlite').DatabaseSync)('/data/autogtm.db').exec(\\\"VACUUM INTO '/data/backup.db'\\\")\""` then `fly ssh sftp get /data/backup.db`.
- Update: pull, then `fly deploy`.
- Stop all sending at once: **Pause everything** in the dashboard, or `curl -X POST -H "Authorization: Bearer $KEY" https://gtm.example.com/api/v1/pause-all`.
