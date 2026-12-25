# ⚡ Stackflow — create your own free website stack in one click

**🌐 Stackflow website:** https://bountyhuntercrypto.github.io/Stackflow/ · **📦 Repo:** https://github.com/BountyHunterCrypto/Stackflow
**🪞 Copy built by Stackflow itself (GitHub-only run):** https://bountyhuntercrypto.github.io/stackflow-site/ · [source repo](https://github.com/BountyHunterCrypto/stackflow-site)

Stackflow creates a **complete, free, auto-deploying website stack** for you — a new GitHub repo, GitHub Pages, a full Python backend on Render, an always-on Cloudflare Worker + D1 backend, a keep-alive cron job, strong generated passwords, and all the settings wired up — from **one form** (the website) **or one GitHub Actions run** (no website needed).

It was built for [PitTool](https://github.com/BountyHunterCrypto/PitTool) (Hypixel Pit stats/pricing/tooling) but works from templates — and it can even build **its own website** (that's how this site was deployed).

> **What you need:** free accounts on GitHub (required), Render / Cloudflare / cron-job.org (optional, for the backends) and the API tokens from them. Stackflow never asks for your account passwords and never signs up on your behalf — you create the accounts/tokens (links below), then everything else is automated.

---

## 🚀 Two ways to use it

### Option A — GitHub-only (no website needed)
1. **Fork** (or use directly) this repo: https://github.com/BountyHunterCrypto/Stackflow → click **Fork**.
2. Create a GitHub token: **[classic PAT with `repo` + `workflow` scopes](https://github.com/settings/tokens/new?scopes=repo,workflow&description=Stackflow)**.
3. In **your** Stackflow repo open **[Settings → Secrets and variables → Actions](https://github.com/settings/secrets/actions)** and add repository secrets (only the ones you want):
   | Secret | Where to get it | Unlocks |
   |---|---|---|
   | `STACKFLOW_ADMIN_TOKEN` | your GitHub PAT above | **required** — creates the repo, secrets, Pages |
   | `RENDER_API_KEY` | [Render → Account Settings → API Keys](https://dashboard.render.com/u/settings/api-keys) (connect GitHub in [Render](https://dashboard.render.com/) first) | auto-create the free Render web service |
   | `CRONJOB_API_KEY` | [cron-job.org Console → Settings](https://console.cron-job.org/settings) | auto-create the 10-minute keep-alive job |
   | `CLOUDFLARE_API_TOKEN` | [Cloudflare API tokens](https://dash.cloudflare.com/profile/api-tokens) — *Edit Cloudflare Workers* + *Account → D1 → Edit* | deploy the always-on Worker + D1 |
   | `CLOUDFLARE_ACCOUNT_ID` | [Cloudflare Workers & Pages overview](https://dash.cloudflare.com/?to=/:account/workers-and-pages) (right sidebar) | same |
   | `HYPIXEL_API_KEY` | [developer.hypixel.net](https://developer.hypixel.net/) (optional) | live Hypixel data on Render |
4. Open **[Actions → “Stackflow — create my own free website stack”](https://github.com/BountyHunterCrypto/Stackflow/actions/workflows/stackflow.yml) → Run workflow** and fill in:
   - `app`: `pittool` (full stack) or `stackflow-site` (this website)
   - `repo_name`: e.g. `my-pittool` · `site_name`: e.g. `My PitTool`
   - `admin_email`, `admin_username` (blank = your GitHub login)
   - `password_mode`: **`generate`** (recommended) — a strong 24-char admin password is generated and written only to your **private** credentials repo
   - `use_pages`: true · `use_render`: true/false · `use_worker`: true/false · `use_cron`: true/false
5. Wait ~1–3 minutes. The run summary lists: new repo, Pages URL, Render URL, Worker status, cron job id, and the **🔐 private credentials repo** `<repo>-credentials` → `credentials.md` (contains the generated admin password + session secret). **Move it to your password manager, then delete that credentials repo.**

> ⚠ In GitHub-only mode use `password_mode = generate` — workflow inputs (including `custom_password`) are visible in the run's metadata. For a custom password use the website (Option B) or edit the secret later in your repo's settings.

> **No Render API key? No problem.** Render is optional: leave the Render API key blank and Stackflow still creates the repo, Pages, secrets and Blueprint link — then click **Deploy Render (1-click Blueprint)** in the results (Render generates `PITTOOL_ADMIN_TOKEN` itself via `generateValue: true`). Stackflow also renames `render.yaml`'s service to your repo name so the Blueprint never collides. And for the Worker backend you don't need any token at all when running locally: `npx wrangler login` (browser OAuth) + `node worker/deploy.mjs` — see PitTool's README “Zero-API-key setup”. A keyless keep-alive Worker lives in PitTool's `keepalive/` folder (`npx wrangler deploy`).

### Option B — The website (fill the form → one button)
Open **https://bountyhuntercrypto.github.io/Stackflow/** (or your own copy), fill in:
1. **Template** — PitTool (full stack) or Stackflow website.
2. **GitHub** — token ([create one](https://github.com/settings/tokens/new?scopes=repo,workflow&description=Stackflow%20Builder)), optional owner, new repo name, branch.
3. **Site details** — site name, admin email, admin username, and **admin password**: choose **generate a strong password automatically** or **use my own password**.
4. **Optional backends** — tick Render (API key + service name + region), Keep-alive cron (cron-job.org API key), Cloudflare Worker (token + account id), Hypixel key.
5. Press **🚀 Create my stack**. Watch the live log; then **download the credentials sheet** (shown once — nothing is stored on the site) and keep it in your password manager.

What the website does for you: verifies your GitHub token → creates the repo from the template (generate-from-template, fork fallback) → generates the admin password + session secret in your browser → saves every secret (sealed-box encrypted in your browser) into the new repo's Actions secrets → enables GitHub Pages → triggers the Render + cron workflow and/or the Worker deploy workflow → shows links + your credentials sheet.

**What gets generated & where it's stored**

| Secret | Generated? | Stored where |
|---|---|---|
| `ADMIN_TOKEN` (your admin password) | ✅ auto (24 chars) or your own | new repo's encrypted Actions secrets; shown once in the credentials sheet / private credentials repo; set as `PITTOOL_ADMIN_TOKEN` on Render (locks `/api/config`) |
| `SESSION_SECRET` | ✅ auto (48 bytes) | new repo's Actions secrets + credentials sheet |
| `RENDER_API_KEY`, `CRONJOB_API_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `HYPIXEL_API_KEY` | from you | new repo's encrypted Actions secrets (never logged, never sent to Stackflow) |
| Variables `SITE_NAME`, `ADMIN_EMAIL`, `ADMIN_USERNAME`, `STACKFLOW_APP` | from you | new repo's Actions variables |

**Move to safety:** save the credentials sheet in a password manager (or print it), then delete the downloaded file / delete the `<repo>-credentials` private repo. GitHub secrets are write-only — if you lose the admin password, just set a new `ADMIN_TOKEN` secret (and Render env var `PITTOOL_ADMIN_TOKEN`) in the repo settings.

---

## 🧠 How it works

```
Website (docs/)                         GitHub Actions workflow (stackflow.yml)
────────────────                        ────────────────────────────────────────
verify GitHub token                     create repo from template (generate → fork fallback)
create repo from template               generate/keep admin password + session secret
generate password + session secret      save all secrets & variables (gh secret set / gh variable set)
encrypt & save secrets (sealed box)     enable GitHub Pages + trigger build
enable Pages + trigger build            Render API  → create free Docker web service (+ PITTOOL_ADMIN_TOKEN env)
dispatch setup / worker workflows       cron-job.org API → create 10-min keep-alive job
show credentials sheet (download)       trigger Worker deploy workflow
                                        write credentials to PRIVATE repo <repo>-credentials
```

Both paths use the same steps; the workflow runs `scripts/stackflow.py`, the website does the GitHub calls directly in your browser.

**Repo layout**
```
Stackflow/
├─ README.md                    this file
├─ templates/
│  ├─ pittool.json              template: PitTool full stack (Pages + Render + Worker + D1)
│  └─ stackflow-site.json       template: Stackflow website (Pages only)
├─ scripts/stackflow.py         GitHub-only automation script (uses gh CLI + Render/cron APIs)
├─ .github/workflows/stackflow.yml   “Run workflow” automation (GitHub-only mode)
└─ docs/                        the Stackflow website (GitHub Pages)
   ├─ index.html · style.css · app.js · .nojekyll
```

**Template format** (`templates/<id>.json`) — add your own to deploy any repo:
```json
{
  "id": "my-app",
  "name": "My app",
  "source": { "owner": "you", "repo": "MyApp" },
  "pages": { "enabled": true, "dir": "/docs", "url": "https://{owner}.github.io/{repo}/" },
  "render": { "supported": true, "dockerfile": "./Dockerfile", "dockerContext": ".", "plan": "free", "healthCheckPath": "/" },
  "worker": { "supported": true, "workflow": "deploy-worker.yml" },
  "setup_workflow": "stackflow-setup.yml",
  "default_repo_name": "my-app-site",
  "description": "My app — built with Stackflow"
}
```

---

## 🧾 Accounts & tokens — manual by design (no auto-signup bots)

Stackflow deliberately does **not** automate creating accounts on Cloudflare / Render / cron-job.org (no Playwright signup bots, no throwaway mail.tm inboxes, no anti-detection flags). Those providers require a human sign-up with CAPTCHA/email verification; automating it with disposable emails breaks their terms and risks your accounts being banned. Instead:

1. Create the free account(s) yourself (links in the table below — ~1 minute each).
2. Create the token(s) you want (links + exact permissions in the table).
3. Paste them into the Stackflow website **or** run the GitHub-only workflow — every token is **verified against the provider's API before anything is created** (GitHub `/user`; Cloudflare `/user/tokens/verify` + D1 list; Render `/v1/owners`; cron-job.org `/jobs`). Invalid ones are skipped with a clear message (e.g. bad Render key → 1-click Blueprint link instead).
4. Prefer the terminal? Every PitTool copy created by Stackflow includes **`deploy.sh` / `deploy.ps1`**: copy `provisioned.example.json` → `provisioned.json`, paste your own keys, run `bash deploy.sh` (or `pwsh -File deploy.ps1`) — it verifies the tokens, builds + deploys the Worker + D1, sets GitHub Actions secrets, deploys the `keepalive/` Worker and creates the cron-job.org job. See PitTool's README → “One-command deploy from provisioned.json”.

## 🔑 What you need (direct links)

| Thing | Where | Required? |
|---|---|---|
| GitHub account + **PAT (`repo` + `workflow`)** | [create token](https://github.com/settings/tokens/new?scopes=repo,workflow&description=Stackflow) | ✅ required |
| **Render** account + API key | [Render dashboard](https://dashboard.render.com/) → connect GitHub → [API keys](https://dashboard.render.com/u/settings/api-keys) | optional (full Python backend) |
| **cron-job.org** account + API key | [console.cron-job.org](https://console.cron-job.org/) → [Settings → API key](https://console.cron-job.org/settings) | optional (keeps Render free awake) |
| **Cloudflare** account + API token + Account ID | [API tokens](https://dash.cloudflare.com/profile/api-tokens) · [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) | optional (always-on Worker + D1) |
| **Hypixel** API key | [developer.hypixel.net](https://developer.hypixel.net/) | optional (live Hypixel data on Render) |

Everything runs on free tiers: GitHub Pages (free forever), GitHub Actions (free for public repos), Render free (750 h/month, sleeps after 15 min idle — kept awake by cron-job.org every 10 min), Cloudflare Workers + D1 free (100k requests/day, 5 GB D1, never sleeps), cron-job.org free.

---

## 🔐 Security & privacy

- **The website stores nothing.** Tokens live only in the page's memory; they are sent only to `api.github.com` / `api.cloudflare.com` and saved (encrypted) as secrets in **your** new repo. Reload = gone. Press **🧹 Clear secrets from this page** when done.
- **Generated passwords** are created with your browser's WebCrypto RNG, shown once, and only written to the credentials sheet (download) — never uploaded anywhere.
- **GitHub-only mode** writes generated credentials only to the private `<repo>-credentials` repo (never to public run logs/summaries). Delete that repo after moving the values to your password manager.
- **Custom passwords in GitHub-only mode** are visible in workflow run inputs — use the website or set `ADMIN_TOKEN` directly in your repo's secrets instead.
- The tool never creates accounts for you and never asks for account passwords — only API tokens you generate yourself.
- After setup you can lock things further: the generated `ADMIN_TOKEN` is set as `PITTOOL_ADMIN_TOKEN` on Render (disables browser key-saving on `/api/config`); add **Cloudflare Access** in front of the Worker, or **GitHub OAuth** for admin pages — see PitTool's [SECURITY.md](https://github.com/BountyHunterCrypto/PitTool/blob/main/SECURITY.md) for step-by-step instructions with links.
- Rotate tokens any time: [GitHub tokens](https://github.com/settings/tokens) · [Render API keys](https://dashboard.render.com/u/settings/api-keys) · [Cloudflare tokens](https://dash.cloudflare.com/profile/api-tokens) · [cron-job.org](https://console.cron-job.org/settings).

---

## 🛠️ Troubleshooting

| Symptom | Fix |
|---|---|
| `Generate from template` fails / falls back to fork | The template repo isn’t marked as a template or your token can’t create repos. Stackflow automatically falls back to fork + rename — make sure the token has `repo` + `workflow` scopes. |
| Repo was created but no files yet | GitHub sometimes needs a few seconds — run again; Stackflow reuses the existing repo and continues. |
| Render service not created | Add `RENDER_API_KEY` secret, and connect GitHub in Render → Account Settings → GitHub. Service names must be unique; check the workflow log for the Render error. |
| Render URL shows “not created” | The Render API call failed — read the `Stackflow Setup` / `Stackflow` run log; usually a missing Render API key, GitHub not connected, or name taken. |
| Worker not deployed | Needs both `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets and a template with `worker.supported = true`. The `Deploy Cloudflare Worker` workflow creates the D1 DB itself. |
| Keep-alive cron not created | Needs `CRONJOB_API_KEY` and a Render URL (Render created in the same run, or `render_url` input). |
| GitHub Pages shows 404 right after setup | Pages build takes ~30 s — refresh. For **private** repos Pages needs a paid GitHub plan; keep the repo public for free Pages. |
| Lost the generated admin password | It’s in the credentials sheet / private credentials repo. If both are gone, set a new `ADMIN_TOKEN` secret in the repo (and `PITTOOL_ADMIN_TOKEN` in Render → Environment). |
| Custom password visible in Actions run | GitHub-only inputs are public — use the website, or change the secret afterwards in repo settings. |
| Workflow fails with 403 | Token lacks scopes — recreate a classic PAT with `repo` + `workflow` ([link](https://github.com/settings/tokens/new?scopes=repo,workflow&description=Stackflow)). |

---

## 🪞 Proof it works: Stackflow builds itself

This website is served from `docs/` on GitHub Pages, and the same site was also generated with Stackflow itself: run the workflow with `app = stackflow-site`, `repo_name = stackflow-site` → it creates a new repo from the `stackflow-site` template, enables Pages, generates credentials, and the copy is live at `https://<owner>.github.io/stackflow-site/`.

## Credits

Built for [PitTool](https://github.com/BountyHunterCrypto/PitTool). Uses GitHub REST API + Actions, Render API, Cloudflare API, cron-job.org API, and tweetnacl (loaded from jsDelivr only to encrypt GitHub secrets in the browser). Not affiliated with GitHub, Render, Cloudflare, cron-job.org, Hypixel or Mojang.
