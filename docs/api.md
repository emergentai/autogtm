# REST API

Base URL: `<AUTOGTM_BASE_URL>/api/v1`. Every request needs `Authorization: Bearer <AUTOGTM_API_KEY>`. The OpenAPI description is at `/api/v1/openapi.json`.

```sh
KEY=...; URL=https://gtm.example.com/api/v1
curl -H "Authorization: Bearer $KEY" $URL/account
curl -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"website":"acme.com"}' $URL/account
curl -H "Authorization: Bearer $KEY" $URL/campaigns
curl -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"count":10}' $URL/campaigns/cmp_.../find-leads
```

| Method and path | |
|---|---|
| `GET /account` | Profile, sender, inboxes, totals, spend |
| `POST /account` `{website}` | Research a website, create draft campaigns |
| `PATCH /account` | Sender details, window, `blacklist_add`, `blacklist_remove` |
| `GET /campaigns`, `POST /campaigns` | List, create |
| `GET /campaigns/{id}`, `PATCH /campaigns/{id}` | A campaign with leads and emails; update targeting |
| `POST /campaigns/{id}/find-leads` `{count}` | Find prospects |
| `POST /campaigns/{id}/write-emails` | Write emails for new leads |
| `POST /campaigns/{id}/start`, `/pause`; `POST /pause-all` | Sending |
| `GET /results[?campaign_id=]` | Counts and activity |
| `GET /leads/{id}`, `POST /leads/{id}/exclude` | A lead; drop it |
| `PATCH /emails/{id}` `{subject, body}` | Edit a drafted email |
| `GET /replies[?status=]`, `POST /replies/{id}/send` `{body}`, `POST /replies/{id}/dismiss` | Replies |
| `GET /blacklist` | Do-not-contact list |
| `GET /jobs/{id}` | A background job |
| `POST /tick` | Send what's due and check inboxes now |

Slow calls (research, finding leads, writing) wait up to 45 seconds. If the work isn't done by then they return `{"job_id": "...", "status": "running"}`; poll `GET /jobs/{id}` until `status` is `done` (the result is in `result`) or `failed`.

Errors are JSON `{"error": "..."}` with status 400 (bad input), 401, 404, 429 (daily AI budget used up) or 500.
