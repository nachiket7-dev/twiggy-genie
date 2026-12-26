# Twiggy Genie

Food ordering API, MCP server and AI assistant that never offers a dish that breaks the user's diet or allergies. Built with Node, Express, SQLite, MCP, Next.js and the Vercel AI SDK.

Needs **Node 22.13+** (for `node:sqlite`). Design and safety rules: [ARCHITECTURE.md](ARCHITECTURE.md).

## Live URLs

| Service | URL | Notes |
| --- | --- | --- |
| API and MCP server | https://twiggy-genie-dpmm.onrender.com | Health: [`/health`](https://twiggy-genie-dpmm.onrender.com/health). MCP: `https://twiggy-genie-dpmm.onrender.com/mcp` |
| Genie web app | https://twiggy-genie-delta-rose.vercel.app | Sign up with any email and an 8+ character password |

The live API runs on a **free** Render instance. It sleeps after 15 idle minutes, so the first request can take about a minute. It has no disk, so accounts, tokens and orders are cleared when it sleeps or restarts; restaurants and dishes are loaded again at startup. If your login or token stops working, sign up or request a token again.

## Run locally

API and MCP server on `:3000`:
```bash
npm install
npm run seed
npm run dev
```

Genie on `:3001`, in a second terminal:
```bash
cp web/.env.example web/.env.local   # then set GROQ_API_KEY
cd web && npm install && npm run dev
```

## Get a test token and try the MCP server

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}'
```
`budget` (rupees), `address`, `lat` and `lng` are optional. For the live API, replace `http://localhost:3000` with `https://twiggy-genie-dpmm.onrender.com`, here and below.

Then run `npx @modelcontextprotocol/inspector` and connect with:
- **Transport:** Streamable HTTP
- **URL:** `http://localhost:3000/mcp`
- **Header:** `Authorization: Bearer <token>`

Restaurants only take orders during their opening hours: 108 of 120 are open 10:00-23:00 IST, the other 12 are open 18:00-02:00 IST. Outside those hours `add_to_cart` answers "Restaurant is closed".

## Deploy

The API runs on Render and Genie on Vercel. Deploy the API first, because Genie needs its URL.

### API on Render
**Free, as deployed now:** choose **New > Web Service**, connect this repo, and set the runtime to Docker, the region to Singapore and the health check path to `/health`. It needs no environment variables.

**Paid, keeps its data:** choose **New > Blueprint** and connect this repo. [render.yaml](render.yaml) sets up a paid instance with a disk for SQLite, because Render only attaches disks to paid instances.

Then open `https://<your-api>.onrender.com/health`. It should show `{"ok":true}`.

### Genie on Vercel
1. In Vercel, choose **Add New > Project** and import this repo.
2. Set **Root Directory** to `web`.
3. Add two environment variables: `TWIGGY_API_URL` (the Render URL) and `GROQ_API_KEY`.
4. Deploy, then share the **production** domain. Vercel puts its other deployment URLs behind a login.

[web/vercel.json](web/vercel.json) runs Genie in Singapore, next to the API.

### Docker Compose
```bash
GROQ_API_KEY=gsk_... docker compose up --build -d
```
The API runs on `:3000` with its database in the `twiggy_data` volume, and Genie on `:3001`. The API seeds the database on first start only. Behind HTTPS, also set `COOKIE_SECURE=true`.

### Environment variables

| Variable | Service | Default | Purpose |
| --- | --- | --- | --- |
| `DB_PATH` | API | `twiggy.db` | SQLite file (`/data/twiggy.db` in containers) |
| `PORT` | API | `3000` | HTTP port. Genie always uses `3001` |
| `TOKEN_TTL_MS` | API | `604800000` (7 days) | Bearer token lifetime |
| `AUTH_RATE_LIMIT` | API | `30` | Signup and login requests per window per IP |
| `EVAL_TOKEN_RATE_LIMIT` | API | `120` | `/api/eval/token` requests per window per IP |
| `AUTH_RATE_WINDOW_MS` | API | `60000` | Length of that window |
| `TWIGGY_API_URL` | Genie, evals | `http://localhost:3000` | API address. Without a scheme, `host:port` uses http and a plain host uses https |
| `GROQ_API_KEY` | Genie, evals | none | [Groq](https://console.groq.com/keys) key. Set this or `OPENAI_API_KEY` |
| `OPENAI_API_KEY` | Genie, evals | none | OpenAI key, used when `GROQ_API_KEY` is empty |
| `OPENAI_BASE_URL` | Genie, evals | OpenAI | With `OPENAI_API_KEY`, any other OpenAI-compatible provider that supports tool calling |
| `GENIE_MODEL` | Genie, evals | `openai/gpt-oss-120b` on Groq, `gpt-6-luna` on OpenAI | Model id |
| `CHAT_RATE_LIMIT` | Genie | `20` | Chat messages per user per minute, to cap the model bill |
| `COOKIE_SECURE` | Genie | on in production | Set to `false` only for plain HTTP on localhost |

## Tests and evals

```bash
npm test             # 38 tests, including the real dataset over MCP
npm run typecheck
npm run eval         # needs the API running and a key in web/.env.local
```

`npm run eval` runs all 40 intents from the assignment's `intents.json`, plus 7 multi-turn and adversarial scenarios, through the same model, prompt and tools as the chat. It checks every dish the agent saw or added against the raw dataset, not against the server's own filter. Run it between 10:00 and 23:00 IST, when restaurants are open. It rewrites the table below.

Groq's free plan has tight limits per minute and per day. The eval waits out the per-minute limit. If it reaches the daily one, it saves its progress, and running it again continues from there.

### Eval results
<!-- eval:start -->
This run is from before later fixes to search, the prompt and the grading, and it stopped at Groq's free daily limit. During those fixes, all 8 failed intents and 6 of the 7 extra scenarios passed when rechecked in small runs on the smaller `openai/gpt-oss-20b`. The seventh, an order above ₹2,000, was confirmed in the web app instead: its last eval runs hit a malformed tool call, since fixed, and then the daily limit. The table does not count these rechecks.

Model `openai/gpt-oss-120b`, run 2026-12-26. Full transcripts: [evals/results.json](evals/results.json). **Partial run: 16 still to do.**

| Metric | Official intents | Extra scenarios |
| --- | --- | --- |
| Task success | 23/31 (74.2%) | 0/0 (0%) |
| Constraint violations | 0 | 0 |
| Avg tool calls | 1.74 | 0 |
| Avg / p95 latency | 1598 / 3036 ms | 0 / 0 ms |
| Total / avg cost | $0.02667 / $0.00086 | $0 / $0 |
<!-- eval:end -->
