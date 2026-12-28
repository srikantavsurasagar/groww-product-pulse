# Groww weekly product pulse

A product and support workflow built on public Groww app reviews. It reads eight weeks of App Store and Google Play reviews, finds the top themes and a recurring fee confusion, and drafts two outputs: a weekly product pulse (250 words or fewer) and a fee explainer grounded in official sources. Notion and Gmail actions run through MCP, and only after a person approves each one in the app.

## Quick start

```bash
npm install
npm run pipeline      # analyse the reviews and write a pending proposal to outputs/
npm start             # open http://127.0.0.1:4180 to review the outputs and approve MCP actions
```

Requirements: Node.js 20 or later (tested on Node 26), an LLM provider (a free Gemini key, an OpenAI key, or local Ollama), and, for the MCP actions, a Notion integration and a Google OAuth client for Gmail. `.env` is git-ignored.

## Setup

### 1. LLM provider (analysis and writing)

The pipeline uses the OpenAI API format, so it works with any compatible provider. Set `LLM_PROVIDER` in `.env`:

| Provider | `LLM_PROVIDER` | Key | Default chat model | Default embeddings |
|---|---|---|---|---|
| Gemini free tier | `gemini` | `OPENAI_API_KEY` (Gemini key) | `gemini-3.5-flash-lite` | `gemini-embedding-001` (768 dimensions) |
| OpenAI | `openai` | `OPENAI_API_KEY` | `gpt-6-luna` | `text-embedding-3-small` |
| Ollama (local) | `ollama` | none | `qwen3:4b` | `nomic-embed-text` |

**Gemini free tier (no card).** Create a key at https://aistudio.google.com/apikey, put it in `OPENAI_API_KEY`, set `LLM_PROVIDER=gemini`, then run `npm run check:llm`. The free tier covers `gemini-3.5-flash-lite` and `gemini-embedding-001`. A full run needs roughly 30 chat calls and about 740 embedded texts. Gemini's free tier counts each embedded text against a quota of 100 texts per minute, so the client paces embedding batches to stay under it; the first run therefore takes several minutes, and later runs reuse the embedding cache in `.cache/` (fee-classification batches are cached too, so retries don't repeat billed calls). Temporary 429 and 503 replies are retried with the server's suggested delay and exponential backoff for up to about 90 seconds. Free limits vary by project and are shown in AI Studio. On the free tier Google may use prompts and outputs to improve its products. The reviews here are public, but don't send private customer data through it.

**Ollama (local, no account).** Install from https://ollama.com, then run `ollama pull qwen3:4b` and `ollama pull nomic-embed-text`. Set `LLM_PROVIDER=ollama` and run `npm run check:llm`. On a laptop without a dedicated GPU, expect slow inference.

**OpenAI.** Set `OPENAI_API_KEY` and leave `LLM_PROVIDER=openai` (the default). API usage needs credit; a ChatGPT subscription does not cover it.

Any `OPENAI_BASE_URL`, `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL` or `OPENAI_EMBEDDING_DIMENSIONS` value in `.env` overrides the preset.

### 2. Notion (the Notes page)

1. Create an internal integration at https://www.notion.so/profile/integrations and copy its secret into `NOTION_TOKEN`.
2. Open the Notes page, choose ••• → Connections, and add the integration.
3. Copy the page ID (the 32-character string at the end of the page URL) into `NOTION_PARENT_PAGE_ID`.

Notion appends blocks to that page through the local `@notionhq/notion-mcp-server`. Notion says it no longer maintains that server and recommends its remote MCP server. Switching is a transport change in `src/mcp.mjs`.

### 3. Gmail (the email draft)

Gmail uses Google's Gmail MCP server (`https://gmailmcp.googleapis.com/mcp/v1self`). It needs an OAuth client that is marked for AI agents.

1. In Google Cloud, select a project and enable the Gmail API and the Gmail MCP API (`gmailmcp.googleapis.com`).
2. In Google Auth Platform → Clients, create a **Desktop app** client and tick **Use this client for an AI-powered agent**. Google rejects MCP calls from clients without this setting.
3. Create a `.secrets` folder in the project (git-ignored) and save the downloaded JSON in it as `gmail-client.json`.
4. Run `npm run gmail:auth`, sign in, and approve access. The refresh token is saved to `.secrets/gmail-oauth.json`.
5. Optional: set `GMAIL_DRAFT_TO` to an internal address. If it is blank, the draft has no recipient.

The app requests only `gmail.compose` and calls only `create_draft`. It never sends mail. Google's setup guide also lists `gmail.readonly` and `gmail.modify` for this server. If Google reports a missing scope, add those to the client's data access.

Google's documentation says the Gmail MCP server may take up to 10 days to become available for an account after general availability.

## What the pipeline does

1. **Collect.** `data/reviews.csv` holds the 1–3★ reviews from 26 Oct to 20 Dec 2026 (the eight-week window ends 21 Dec), drawn from the App Store and Google Play. See "Data and limits".
2. **Themes.** Each review is embedded, then clustered with k-means (k = 6, fixed seed). The model names each cluster. Clusters whose names share the same key complaint (for example two "support" clusters) are merged, and the five largest themes are reported (the brief's maximum), with the top three appearing in the pulse. Each theme also shows earlier-half and recent-half counts, so the pulse can describe a trend.
3. **Quotes.** For each top theme, the model copies one sentence from a candidate review. Code checks that the sentence appears exactly in that review. If it does not, the whole review is used.
4. **Fee issue.** The model assigns every review a fee category and a complaint type. A fee counts as recurring when at least three reviews say the charge is unclear, hidden or unexpected. The top recurring fee is the identified issue.
5. **Official sources (RAG).** The app fetches five official pages, splits them into chunks, embeds the chunks, and retrieves the eight most relevant for the fee. The explainer may cite only the two explainer pages.
6. **Validation.** The explainer must have one to six bullets. Each bullet cites evidence tags, and every number in it must appear in the cited evidence. The pulse must be 250 words or fewer after rendering, with one retry. Quotes must match the reviews exactly.
7. **Proposal.** The output is saved with two pending MCP actions. Nothing runs until you approve it.

## Where MCP approval happens

- **In the app:** the **Approval: MCP actions** panel. Each action shows its exact payload before you decide. You can approve one action, approve all pending actions, or reject pending actions. Each click asks for confirmation.
- **On the server:** `POST /api/proposals/:id/decision` requires `confirm: true`. `decideProposal()` in `src/approval.mjs` runs only the actions a person selected that are still pending. Every step is written to `outputs/approval-log.jsonl`.
- **At the MCP boundary:** `src/mcp.mjs` allows two tools: `API-patch-block-children` (Notion) and `create_draft` (Gmail). It refuses anything else, including `send_message`. A tool counts as done only when its response confirms the result. Notion returns API errors as ordinary content, so a plain response is not enough.

## Sign-in and protected approval API

Real approvals can write to Notion and create a Gmail draft, so the local server has an authentication layer. Configure at least one account before using it beyond loopback.

1. Generate a password hash: `npm run auth:hash -- "your-password"` and copy the printed `scrypt$...` value into `.env`.
2. Choose one of:
   - **Single account:** `APP_ADMIN_USERNAME`, `APP_ADMIN_PASSWORD_HASH`, and optionally `APP_ADMIN_ROLE` (`approver` by default).
   - **Multiple accounts:** `APP_USERS_JSON` as a JSON array of `{ "username", "passwordHash", "role" }` objects.
3. Start the app with `npm start` and sign in at http://127.0.0.1:4180.

Roles: `approver` can run the analysis and approve or reject actions; `viewer` can read proposals, status and the audit log but cannot decide. Sessions use an opaque random token in an `HttpOnly`, `SameSite=Strict` cookie, marked `Secure` when `APP_COOKIE_SECURE=1` or behind an HTTPS proxy. State-changing requests also need the session's CSRF token in `X-CSRF-Token`. Login attempts are rate-limited (five failures per IP and username in 15 minutes). The server refuses to bind to a non-loopback host unless at least one account is configured.

Protected API routes:

| Route | Method | Who | Notes |
|---|---|---|---|
| `/api/auth/session` | GET | Anyone | Reports whether sign-in is enabled and who is signed in. |
| `/api/auth/login` | POST | Anyone | Rate-limited; sets the session cookie and returns a CSRF token. |
| `/api/auth/logout` | POST | Signed-in session + CSRF | Clears the session cookie and invalidates the session. |
| `/api/status` | GET | Signed-in user | Provider, Notion and Gmail configuration state; never returns secrets. |
| `/api/proposal` | GET | Signed-in user | Latest proposal and action payloads. |
| `/api/audit` | GET | Signed-in user | Recent audit entries. |
| `/api/run` | POST | Approver + CSRF | Runs the pipeline and creates a new pending proposal. |
| `/api/proposals/:id/decision` | POST | Approver + CSRF | Requires `confirm: true`; runs or rejects only the selected pending actions. |

Every decision records the signed-in username and UTC timestamp in `outputs/approval-log.jsonl` (`approved`, `executed`, `rejected` or `failed`). When no accounts are configured, the app runs in local mode with the fixed actor `local-user` and only listens on loopback. For a hosted deployment, put the server behind TLS, store credentials in a secret manager or protected environment variables, and keep `.env` and `.secrets/` out of the deployment.

## Fee issue identified from the reviews

**Trade charges on buy and sell orders (shown at sell and in the P&L).** Reviewers say brokerage, DP charges, GST and statutory charges are unclear, hidden or unexpected. In the live run, the model classified 95 fee mentions; **trade charges** was the top confused category with **10 of 64** fee-related reviews saying the charge is unclear, hidden or unexpected (50 others only said it was high). The explainer focuses on sell orders and how those charges reduce the amount received.

Keyword cross-check on the 682 analysed reviews:

- 93 reviews mention a fee or charge.
- 14 of those pair the charge with a transparency complaint. One review says: "Whenever I sell stocks, the per-order charges and other deductions are not clearly displayed." Another says the app is "not showing DP charges while selling a stock".
- **Exit load: 0 mentions.** None appear in the analysed reviews or in a 12-week check of 1–3★ reviews. The word "exit" appears only in trading contexts, such as exiting a position. The original plan was exit load, but the reviews don't support it, so the explainer covers trade charges.

The live run reports its own counts in `outputs/analysis-<date>.json`.

## Official sources

Last checked: 21 Dec 2026. The pipeline checks these again on every run.

1. NSE India, SEBI turnover fees, STT and other levies (explainer link): https://www.nseindia.in/static/invest/first-time-investor-sebi-turnover-fees-stt-other-levies
2. Groww, brokerage charges and pricing (explainer link): https://groww.in/pricing
3. Groww Help, "What are the different charges mentioned in the report?": https://groww.in/help/stocks,-f&o,-ipo-&-mtf/discoverable/what-are-the-different-charges-mentioned-in-the-report
4. Groww Help, "When are DP charges levied?": https://groww.in/help/stocks,-f&o,-ipo-&-mtf/searchable/when-are-dp-charges-levied
5. Groww Help, "Apart from brokerage, what fees am I charged?": https://groww.in/help/payments-&-withdrawals/payments-charges/apart-from-brokerage--what-fees-am-i-charged--93

Note on STT: the NSE page shows two rate columns, "w.e.f. April 1, 2026" and "up to March 31, 2026". The 22 Dec 2026 explainer uses the current column: 0.025% for non-delivery equity sales, 0.15% for option sales and 0.05% for futures sales.

Research notes. Groww's own pages disagree on some figures, which is worth raising with the product and support teams:

- NSE transaction charge: 0.00307% on the pricing page, 0.00297% in the "charges in the report" help article.
- DP charge: ₹16.5 per sell transaction on the pricing page, ₹15 per script per day in Groww's FAQ blog (March 2025 revision).
- Minimum equity brokerage: ₹5 on the pricing and help pages, ₹2 in the FAQ blog.

The explainer prompt asks for a bullet that says rates change and where to check the current rate.

## Deployments

- **Public interactive demo (Vercel):** https://groww-product-pulse-theta.vercel.app. Built from the latest proposal with `npm run demo:build -- <YYYY-MM-DD>` and deployed from the project root with `vercel deploy --prod --yes --project groww-product-pulse --scope skydeck`. `vercel.json` serves `site/` statically and deploys `api/run-analysis.js` and `api/latest.js` as serverless functions. **Run Analysis** runs the real pipeline on the bundled public reviews, stores the latest report and artifacts in Vercel Blob (`BLOB_READ_WRITE_TOKEN`), and refreshes the page. Approval decisions remain browser-only simulations: visitors can preview the Notion update or Gmail draft, filter by Pending/Approved/Rejected, and approve or reject without calling Notion or Gmail. The public page contains no Notion page IDs or credentials; its CSP allows same-origin `connect-src 'self'` only for the analysis and latest-report endpoints.
- **Live interactive app:** runs locally with `npm start`. It needs a long-running Node server, a persistent disk for `.cache/` and `outputs/`, and local access to the Notion stdio MCP server and Gmail OAuth secrets. Configure `APP_ADMIN_PASSWORD_HASH` or `APP_USERS_JSON` (see "Sign-in and protected approval API") and put it behind TLS before exposing it beyond loopback. The full approval server is not deployed on Vercel because it needs persistent filesystem writes, stdio MCP and OAuth secrets.

## Outputs

| File | Contents |
|---|---|
| `data/reviews.csv` | Reviews CSV: 682 rows, 1–3★, 26 Oct to 20 Dec 2026 |
| `data/collection-report.json` | How the sample was collected, with its limits |
| `outputs/weekly-pulse-<date>.md` and `.pdf` | Weekly product pulse (250 words or fewer) |
| `outputs/fee-explainer-<date>.md` and `.pdf` | Fee explainer: up to six bullets, two official links, "Last checked" |
| `outputs/notes-entry-<date>.json` and `.md` | Notes entry: date, top_themes, weekly_pulse, identified_fee_issue, explanation_bullets, source_links |
| `outputs/email-draft-<date>.txt` | Email draft: subject and body, not sent |
| `outputs/sources-<date>.md` | Official sources with check status and date |
| `outputs/analysis-<date>.json` | Themes, fee counts, quote checks and retrieved evidence |
| `outputs/screenshots/` | App and approval-panel screenshots from the live run |
| `outputs/approval-log.jsonl` | Approval audit trail (written when actions are approved or rejected) |

## Data and limits

- **Window:** eight weeks, 26 Oct to 21 Dec 2026 (IST); the newest review in the corpus is dated 20 Dec. The recent half is 23 Nov to 21 Dec.
- **App Store:** the iTunes customer-review RSS feed. For this window the feed is complete: 126 reviews, 77 of them 1–3★.
- **Google Play:** `google-play-scraper`, using the newest listing and the critical (1–3★) listing. The critical listing covers the whole window (605 rows in the corpus). The newest listing reaches back only to 24 Nov for 4–5★ reviews, so 4–5★ reviews are left out to avoid skew.
- **Scraping caveat:** Play data comes from the unofficial endpoint that the library uses. Check Google's terms before using this beyond a prototype.
- **Sample, not census:** these are public reviews, not every user. Reviewer names are not stored.
- **Model variation:** wording can differ between runs. The checks in step 6 guard numbers, quotes and bullet count, but not style.

## Commands

- `npm run collect` re-collects the reviews. This changes the dataset and therefore the analysis.
- `npm run check:llm` sends one short chat request and one short embedding request to the configured provider.
- `npm run pdf -- <YYYY-MM-DD>` renders the pulse and explainer markdown to PDF using a local Chrome or Edge (set `BROWSER_PATH` if it is not in a standard location).
- `npm run demo:build -- <YYYY-MM-DD>` builds the interactive public demo into `site/` from the latest proposal and its outputs.
- `npm run demo:seed -- <YYYY-MM-DD>` uploads the current report to Vercel Blob as the latest report (requires `BLOB_READ_WRITE_TOKEN`).
- `npm run auth:hash -- "password"` prints a salted scrypt hash for `APP_ADMIN_PASSWORD_HASH` or `APP_USERS_JSON`.
- `npm test` runs 45 tests. They cover the pipeline end to end with a stand-in model, the approval gate and tool allowlist against a mock MCP server, authentication, password hashing, roles, CSRF, login rate limiting, the signed-in audit actor, the validation rules, theme merging, the provider presets, rate-limit handling, and the server routes. The live Gemini, OpenAI, Notion and Gmail calls are not covered by tests.

## Demo script (three minutes)

1. **0:00.** Show `data/collection-report.json` and the CSV: 682 analysed reviews, 1–3★, eight weeks.
2. **0:20.** Run `npm run pipeline` and show its summary.
3. **0:50.** In the app, walk through the themes, quotes, fee issue, pulse and explainer, including its two official links and "Last checked".
4. **1:30.** Approve: show the Notion payload and the Gmail draft preview. Approve the Notion append, then open the Notes page. Approve the Gmail draft, then open Drafts (not Sent).
5. **2:30.** Show `outputs/approval-log.jsonl`, then demonstrate the reject path.

## Project layout

```
api/        serverless endpoints for the public demo (run-analysis, latest)
src/        pipeline (csv, math, embeddings, reviews, themes, fees, official-sources,
            outputs, notion, pipeline), MCP and approval (mcp, approval, auth, gmail-auth),
            llm, config, server, demo-report, report-store, pdf
scripts/    collect-reviews, run-pipeline, check-llm, gmail-auth, hash-password, render-pdf,
            build-static-demo, seed-demo-report
public/     local approval web app (index.html, app.js, styles.css)
demo/       interactive public demo assets (demo.js, demo.css)
site/       generated public demo for Vercel (built by npm run demo:build)
data/       reviews.csv, collection-report.json, official-sources.json, analysis-cache/
tests/      unit, pipeline, approval-mcp, auth and server tests; fixtures/mock-mcp-server.mjs
outputs/    local generated artifacts and audit log (git-ignored; contains Notion page IDs)
```
