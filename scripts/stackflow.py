#!/usr/bin/env python3
"""Stackflow — create and configure a complete free website stack from GitHub Actions (or locally).

Reads its configuration from environment variables (set by .github/workflows/stackflow.yml), uses the
`gh` CLI (authenticated via GH_TOKEN) for GitHub, and plain HTTPS for Render / cron-job.org.

Steps:
  1. Create (or reuse) the target repository from a template repo (GitHub "generate from template", fork fallback).
  2. Generate strong secrets (or use your own password) for the app's admin token + session secret.
  3. Save all secrets/variables into the new repo's GitHub Actions secrets (encrypted by GitHub).
  4. Enable GitHub Pages and trigger a build.
  5. Optionally create a free Render web service (Render API) and a cron-job.org keep-alive job.
  6. Optionally trigger the Cloudflare Worker deploy workflow.
  7. Write the generated credentials into a PRIVATE companion repo `<repo>-credentials` (never into logs/summaries).

Run locally:  GH_TOKEN=... python scripts/stackflow.py   (with the same env vars as the workflow)
"""
from __future__ import annotations

import json
import os
import secrets as pysecrets
import string
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEMPLATES = ROOT / "templates"
GH_API = "https://api.github.com"
RENDER_API = "https://api.render.com/v1"
CRON_API = "https://api.cron-job.org"


# --------------------------------------------------------------------------- helpers

def env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def truthy(v: str) -> bool:
    return str(v or "").strip().lower() in ("1", "true", "yes", "on")


def log(msg: str) -> None:
    print(msg, flush=True)


def mask(value: str) -> None:
    if value:
        print(f"::add-mask::{value}", flush=True)


def summary(lines: list[str]) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    text = "\n".join(lines) + "\n"
    if path:
        try:
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(text)
        except Exception:
            pass
    log("----- SUMMARY -----")
    log(text)


def run(cmd: list[str], input_text: str | None = None, check: bool = True) -> subprocess.CompletedProcess:
    proc = subprocess.run(cmd, input=input_text, text=True, capture_output=True)
    if check and proc.returncode != 0:
        raise RuntimeError(f"command failed ({proc.returncode}): {' '.join(cmd[:3])}…\n{proc.stderr.strip()[:600]}")
    return proc


def gh_api(method: str, path: str, body=None, check: bool = True):
    cmd = ["gh", "api", "--method", method, path]
    input_text = None
    if body is not None:
        cmd += ["--input", "-"]
        input_text = json.dumps(body)
    proc = run(cmd, input_text=input_text, check=False)
    if proc.returncode != 0:
        if check:
            raise RuntimeError(f"GitHub API {method} {path} failed: {proc.stderr.strip()[:400]}")
        return None
    out = proc.stdout.strip()
    if not out:
        return None
    try:
        return json.loads(out)
    except Exception:
        return out


def gh_json(path: str, check: bool = True):
    return gh_api("GET", path, check=check)


def gh_secret_set(repo: str, name: str, value: str) -> bool:
    proc = run(["gh", "secret", "set", name, "--repo", repo, "--body", value], check=False)
    if proc.returncode != 0:
        log(f"⚠ Could not set secret {name} on {repo}: {proc.stderr.strip()[:200]}")
        return False
    log(f"✓ Secret {name} saved to {repo}")
    return True


def gh_variable_set(repo: str, name: str, value: str) -> bool:
    proc = run(["gh", "variable", "set", name, "--repo", repo, "--body", value], check=False)
    if proc.returncode != 0:
        log(f"⚠ Could not set variable {name} on {repo}: {proc.stderr.strip()[:200]}")
        return False
    log(f"✓ Variable {name} saved to {repo}")
    return True


def http_json(method: str, url: str, token: str, body=None, timeout: int = 40):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, method=method, data=data, headers={
        "Authorization": "Bearer " + token, "Accept": "application/json",
        "Content-Type": "application/json", "User-Agent": "Stackflow/1.0",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
            return resp.status, (json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            return exc.code, json.loads(raw)
        except Exception:
            return exc.code, {"error": raw[:300]}


def verify_cf(token: str, account_id: str) -> tuple[bool, str]:
    code, j = http_json("GET", "https://api.cloudflare.com/client/v4/user/tokens/verify", token)
    if code != 200 or not (isinstance(j, dict) and j.get("success")):
        return False, f"Cloudflare token invalid (HTTP {code}) — create one at https://dash.cloudflare.com/profile/api-tokens"
    code2, _j2 = http_json("GET", f"https://api.cloudflare.com/client/v4/accounts/{account_id}/d1/database", token)
    if code2 != 200:
        return False, f"Cloudflare token lacks Account → D1 → Edit (D1 list HTTP {code2}) — add that permission to the token"
    return True, "ok"


def verify_render(key: str) -> tuple[bool, str]:
    code, _j = http_json("GET", RENDER_API + "/owners?limit=1", key)
    if code != 200:
        return False, f"Render API key rejected (HTTP {code}) — create one at https://dashboard.render.com/u/settings/api-keys"
    return True, "ok"


def verify_cron(key: str) -> tuple[bool, str]:
    code, _j = http_json("GET", CRON_API + "/jobs", key)
    if code != 200:
        return False, f"cron-job.org API key rejected (HTTP {code}) — copy it from https://console.cron-job.org/settings"
    return True, "ok"


def gen_password(length: int = 24) -> str:
    alphabet = string.ascii_letters + string.digits + "!@#$%^&*-_=+"
    while True:
        pw = "".join(pysecrets.choice(alphabet) for _ in range(length))
        if (any(c.islower() for c in pw) and any(c.isupper() for c in pw)
                and any(c.isdigit() for c in pw) and any(c in "!@#$%^&*-_=+" for c in pw)):
            return pw


def slugify(text: str) -> str:
    out = "".join(c if (c.isalnum() or c == "-") else "-" for c in text.lower())
    while "--" in out:
        out = out.replace("--", "-")
    return out.strip("-")[:50] or "site"


# --------------------------------------------------------------------------- main steps

def load_template(app_id: str) -> dict:
    path = TEMPLATES / f"{app_id}.json"
    if not path.exists():
        raise RuntimeError(f"Unknown app template '{app_id}' (available: {', '.join(p.stem for p in TEMPLATES.glob('*.json'))})")
    return json.loads(path.read_text(encoding="utf-8"))


def create_or_reuse_repo(owner: str, repo: str, tpl: dict, branch: str, private: bool) -> dict:
    """Create the target repo from the template repo (generate-from-template, fork fallback) or reuse it."""
    src_owner = tpl["source"]["owner"]
    src_repo = tpl["source"]["repo"]
    existing = gh_json(f"repos/{owner}/{repo}", check=False)
    if isinstance(existing, dict) and existing.get("id"):
        perms = existing.get("permissions") or {}
        if not perms.get("push"):
            raise RuntimeError(f"Repo {owner}/{repo} already exists but this token cannot push to it.")
        log(f"✓ Reusing existing repo {owner}/{repo}")
        return existing

    log(f"Creating {owner}/{repo} from template {src_owner}/{src_repo} …")
    created = gh_api("POST", f"repos/{src_owner}/{src_repo}/generate", {
        "owner": owner, "name": repo, "description": tpl.get("description") or f"My {tpl.get('name', repo)}",
        "private": bool(private), "include_all_branches": False,
    }, check=False)
    if not (isinstance(created, dict) and created.get("id")):
        log("  template generate unavailable — falling back to fork …")
        fork = gh_api("POST", f"repos/{src_owner}/{src_repo}/forks", {}, check=False)
        if not (isinstance(fork, dict) and fork.get("id")):
            raise RuntimeError("Could not create the repository (template generate and fork both failed).")
        f_owner = (fork.get("owner") or {}).get("login") or owner
        f_name = fork.get("name") or src_repo
        if f_owner != owner:
            raise RuntimeError(f"Fork landed in {f_owner}/{f_name}; set OWNER to {f_owner} and REPO_NAME to {f_name}.")
        for _ in range(20):
            time.sleep(2)
            cur = gh_json(f"repos/{owner}/{f_name}", check=False)
            if isinstance(cur, dict) and cur.get("id"):
                break
        if f_name != repo:
            gh_api("PATCH", f"repos/{owner}/{f_name}", {"name": repo}, check=False)
            log(f"  renamed fork {f_name} → {repo}")
    # wait until the repo has content on the branch
    for _ in range(30):
        time.sleep(2)
        info = gh_json(f"repos/{owner}/{repo}", check=False)
        if isinstance(info, dict) and info.get("id"):
            contents = gh_api("GET", f"repos/{owner}/{repo}/contents?ref={branch}", check=False)
            if isinstance(contents, list) and contents:
                log(f"✓ Created repo {owner}/{repo} ({'private' if info.get('private') else 'public'})")
                return info
    raise RuntimeError(f"Repo {owner}/{repo} was created but has no files on branch '{branch}' yet — check the template repo.")


def enable_pages(owner: str, repo: str, branch: str, pages_dir: str) -> str:
    url = f"https://{owner.lower()}.github.io/{repo}/"
    res = gh_api("POST", f"repos/{owner}/{repo}/pages", {"source": {"branch": branch, "path": pages_dir}}, check=False)
    if isinstance(res, dict) and res.get("html_url"):
        url = res["html_url"]
        log(f"✓ GitHub Pages enabled → {url}")
    else:
        cur = gh_json(f"repos/{owner}/{repo}/pages", check=False)
        if isinstance(cur, dict) and cur.get("html_url"):
            url = cur["html_url"]
            log(f"✓ GitHub Pages already enabled → {url}")
        else:
            log(f"⚠ Could not enable GitHub Pages automatically — enable it manually in Settings → Pages (branch {branch}, folder {pages_dir}).")
    gh_api("POST", f"repos/{owner}/{repo}/pages/builds", {}, check=False)
    return url


def render_ensure_service(api_key: str, owner_id: str, name: str, region: str, repo_full: str, branch: str,
                          tpl: dict, admin_token: str, hypixel_key: str) -> dict:
    """Create (or reuse) a free Docker web service on Render. Returns {url, dashboardUrl, id, name}."""
    headers_token = api_key
    if not owner_id:
        code, owners = http_json("GET", RENDER_API + "/owners?limit=1", headers_token)
        if code != 200 or not owners:
            raise RuntimeError(f"Render API: could not read workspace/owner (HTTP {code}) — check RENDER_API_KEY.")
        first = owners[0].get("owner") or owners[0] if isinstance(owners, list) else owners
        owner_id = first.get("id") or ""
    if not owner_id:
        raise RuntimeError("Render API: no workspace id found.")

    code, found = http_json("GET", RENDER_API + f"/services?name={urllib.parse.quote(name)}&limit=1", headers_token)
    service_id = ""
    if code == 200 and isinstance(found, list) and found:
        service_id = ((found[0] or {}).get("service") or {}).get("id") or ""
    if service_id:
        log(f"✓ Reusing Render service {name} ({service_id})")
    else:
        rcfg = tpl.get("render") or {}
        env_vars = [{"key": "PYTHONUNBUFFERED", "value": "1"}]
        if admin_token:
            env_vars.append({"key": "PITTOOL_ADMIN_TOKEN", "value": admin_token})
        if hypixel_key:
            env_vars.append({"key": "HYPIXEL_API_KEY", "value": hypixel_key})
        body = {
            "type": "web_service", "name": name, "ownerId": owner_id,
            "repo": f"https://github.com/{repo_full}", "branch": branch,
            "autoDeployTrigger": "commit",
            "serviceDetails": {
                "runtime": "docker", "plan": rcfg.get("plan", "free"), "region": region,
                "healthCheckPath": rcfg.get("healthCheckPath", "/"),
                "envSpecificDetails": {
                    "dockerfilePath": rcfg.get("dockerfile", "./Dockerfile"),
                    "dockerContext": rcfg.get("dockerContext", "."),
                },
                "envVars": env_vars,
            },
        }
        code, resp = http_json("POST", RENDER_API + "/services", headers_token, body)
        if code not in (200, 201, 202):
            msg = (resp.get("message") if isinstance(resp, dict) else None) or json.dumps(resp)[:300]
            raise RuntimeError(f"Render API create service failed (HTTP {code}): {msg}. "
                               "Make sure Render is connected to GitHub (Account Settings → GitHub) and the service name is unique.")
        service_id = ((resp.get("service") or resp) or {}).get("id") or ""
        log(f"✓ Created Render service {name} ({service_id}) — first build takes ~1–2 minutes")
    code, info = http_json("GET", RENDER_API + f"/services/{service_id}", headers_token)
    svc = (info.get("service") if isinstance(info, dict) else None) or {}
    sd = svc.get("serviceDetails") or {}
    url = sd.get("url") or f"https://{name}.onrender.com"
    return {"id": service_id, "name": name, "url": url, "dashboardUrl": svc.get("dashboardUrl") or "https://dashboard.render.com"}


def cron_ensure_job(api_key: str, target_url: str, title: str = "Stackflow keep-alive") -> str:
    """Create a cron-job.org job pinging target_url every 10 minutes (skips if one already exists)."""
    target = target_url.rstrip("/") + "/"
    code, jobs = http_json("GET", CRON_API + "/jobs", api_key)
    if code == 200 and isinstance(jobs, dict):
        for j in jobs.get("jobs") or []:
            if (j.get("url") or "").rstrip("/") == target.rstrip("/") and title in (j.get("title") or ""):
                log(f"✓ Keep-alive cron job already exists (#{j.get('jobId')}) for {target}")
                return str(j.get("jobId") or "")
    body = {"job": {
        "url": target, "enabled": True, "title": title, "saveResponses": False,
        "requestMethod": 0, "requestTimeout": 30,
        "schedule": {"timezone": "UTC", "expiresAt": 0, "hours": [-1], "mdays": [-1],
                     "minutes": [0, 10, 20, 30, 40, 50], "months": [-1], "wdays": [-1]},
    }}
    code, resp = http_json("PUT", CRON_API + "/jobs", api_key, body)
    if code not in (200, 201):
        raise RuntimeError(f"cron-job.org create job failed (HTTP {code}): {json.dumps(resp)[:200]}")
    job_id = str(resp.get("jobId") or "")
    log(f"✓ Created cron-job.org keep-alive job #{job_id} → {target} every 10 minutes")
    return job_id


def patch_render_yaml_name(repo_full: str, branch: str, new_name: str) -> None:
    """Rename the Render service in render.yaml so a 1-click Blueprint deploy never collides on onrender.com."""
    import base64
    import re
    cur = gh_api("GET", f"repos/{repo_full}/contents/render.yaml?ref={branch}", check=False)
    if not (isinstance(cur, dict) and cur.get("content")):
        return
    text = base64.b64decode(cur["content"]).decode("utf-8", "replace")
    patched = re.sub(r"(?m)^(\s*name:\s*).*$", lambda m: m.group(1) + new_name, text, count=1)
    if patched == text:
        return
    gh_api("PUT", f"repos/{repo_full}/contents/render.yaml", {
        "message": "Stackflow: unique Render service name",
        "content": base64.b64encode(patched.encode("utf-8")).decode("ascii"),
        "sha": cur.get("sha"), "branch": branch,
    }, check=False)
    log(f"✓ render.yaml service name set to '{new_name}'")


def write_credentials_repo(owner: str, target_repo: str, sheet: str) -> str:
    """Store the credentials sheet in a PRIVATE repo `<target>-credentials` (never printed to logs)."""
    creds_repo = f"{target_repo}-credentials"
    existing = gh_json(f"repos/{owner}/{creds_repo}", check=False)
    if not (isinstance(existing, dict) and existing.get("id")):
        created = gh_api("POST", "user/repos", {
            "name": creds_repo, "private": True,
            "description": f"PRIVATE credentials for {owner}/{target_repo} — move to a password manager, then delete this repo.",
            "auto_init": True,
        }, check=False)
        if not (isinstance(created, dict) and created.get("id")):
            raise RuntimeError("Could not create the private credentials repo.")
        for _ in range(15):
            time.sleep(2)
            if isinstance(gh_json(f"repos/{owner}/{creds_repo}", check=False), dict):
                break
    import base64
    content_b64 = base64.b64encode(sheet.encode("utf-8")).decode("ascii")
    cur = gh_api("GET", f"repos/{owner}/{creds_repo}/contents/credentials.md", check=False)
    sha = cur.get("sha") if isinstance(cur, dict) else None
    body = {"message": "Update Stackflow credentials", "content": content_b64, "branch": "main"}
    if sha:
        body["sha"] = sha
    res = gh_api("PUT", f"repos/{owner}/{creds_repo}/contents/credentials.md", body, check=False)
    if not (isinstance(res, dict) and res.get("content")):
        raise RuntimeError("Could not write credentials.md to the private credentials repo.")
    return f"https://github.com/{owner}/{creds_repo}/blob/main/credentials.md"


# --------------------------------------------------------------------------- main

def main() -> int:
    gh_token = env("GH_TOKEN") or env("GITHUB_TOKEN")
    if not gh_token:
        log("ERROR: GH_TOKEN is not set (add a STACKFLOW_ADMIN_TOKEN secret = GitHub PAT with repo + workflow scopes).")
        return 1
    os.environ["GH_TOKEN"] = gh_token
    os.environ.setdefault("GH_PROMPT_DISABLED", "1")

    app_id = env("APP", "pittool")
    tpl = load_template(app_id)
    me = gh_json("user")
    my_login = me.get("login") or ""
    owner = env("OWNER") or my_login
    branch = env("BRANCH", "main")
    site_name = env("SITE_NAME") or tpl.get("name") or "My site"
    admin_email = env("ADMIN_EMAIL") or ""
    admin_username = env("ADMIN_USERNAME") or my_login
    repo = slugify(env("REPO_NAME") or tpl.get("default_repo_name") or f"{app_id}-site")
    private_repo = truthy(env("PRIVATE_REPO", "false"))
    use_pages = truthy(env("USE_PAGES", "true")) and bool((tpl.get("pages") or {}).get("enabled", True))
    use_render = truthy(env("USE_RENDER", "true")) and bool((tpl.get("render") or {}).get("supported"))
    use_worker = truthy(env("USE_WORKER", "false")) and bool((tpl.get("worker") or {}).get("supported"))
    use_cron = truthy(env("USE_CRON", "true"))
    region = env("RENDER_REGION", "oregon")
    render_name = slugify(env("RENDER_SERVICE_NAME") or repo)
    password_mode = env("PASSWORD_MODE", "generate").lower()
    custom_password = env("CUSTOM_PASSWORD", "")

    render_key = env("RENDER_API_KEY")
    cron_key = env("CRONJOB_API_KEY")
    cf_token = env("CLOUDFLARE_API_TOKEN")
    cf_account = env("CLOUDFLARE_ACCOUNT_ID")
    hypixel_key = env("HYPIXEL_API_KEY")
    deploy_hook = env("RENDER_DEPLOY_HOOK")
    render_owner_id = env("RENDER_OWNER_ID")

    # ---- verify every provided provider token BEFORE doing anything (fail early with clear messages) ----
    if cf_token and cf_account:
        ok, msg = verify_cf(cf_token, cf_account)
        if ok:
            log("✓ Cloudflare token verified (Workers + D1 access)")
        else:
            log(f"⚠ {msg} — skipping Cloudflare Worker setup (secrets not saved).")
            cf_token, cf_account = "", ""
    elif cf_token or cf_account:
        log("⚠ Cloudflare needs BOTH CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID — skipping Worker setup.")
        cf_token, cf_account = "", ""
    if render_key:
        ok, msg = verify_render(render_key)
        if ok:
            log("✓ Render API key verified")
        else:
            log(f"⚠ {msg} — skipping automatic Render creation; a 1-click Blueprint link will be shown instead.")
            render_key = ""
    if cron_key:
        ok, msg = verify_cron(cron_key)
        if ok:
            log("✓ cron-job.org API key verified")
        else:
            log(f"⚠ {msg} — skipping keep-alive cron job.")
            cron_key = ""

    admin_token = custom_password if (password_mode == "custom" and custom_password) else gen_password(24)
    session_secret = pysecrets.token_urlsafe(48)
    mask(admin_token)
    mask(session_secret)
    for s in (render_key, cron_key, cf_token, hypixel_key, deploy_hook):
        mask(s)

    log(f"Stackflow · app={app_id} · owner={owner} · repo={repo} · branch={branch}")
    repo_info = create_or_reuse_repo(owner, repo, tpl, branch, private_repo)
    repo_full = f"{owner}/{repo}"
    if repo_info.get("private"):
        log("ℹ Private repo: GitHub Pages on private repos needs a paid GitHub plan — use a public repo for free Pages.")
    if (tpl.get("render") or {}).get("supported"):
        try:
            patch_render_yaml_name(repo_full, branch, render_name)
        except Exception as exc:
            log(f"⚠ Could not patch render.yaml name: {exc}")

    # ---- secrets & variables ----
    secrets_to_set = {"ADMIN_TOKEN": admin_token, "SESSION_SECRET": session_secret}
    for name, val in (("RENDER_API_KEY", render_key), ("RENDER_DEPLOY_HOOK", deploy_hook),
                      ("CRONJOB_API_KEY", cron_key), ("CLOUDFLARE_API_TOKEN", cf_token),
                      ("CLOUDFLARE_ACCOUNT_ID", cf_account), ("HYPIXEL_API_KEY", hypixel_key)):
        if val:
            secrets_to_set[name] = val
    for name, val in secrets_to_set.items():
        gh_secret_set(repo_full, name, val)
    for name, val in (("SITE_NAME", site_name), ("ADMIN_EMAIL", admin_email), ("ADMIN_USERNAME", admin_username),
                      ("STACKFLOW_APP", app_id)):
        gh_variable_set(repo_full, name, val)

    # ---- GitHub Pages ----
    pages_url = ""
    if use_pages:
        pages_dir = (tpl.get("pages") or {}).get("dir", "/docs")
        pages_url = enable_pages(owner, repo, branch, pages_dir)
        if pages_url == f"https://{owner.lower()}.github.io/{repo}/":
            # enable_pages returns the guessed URL when the API failed or already existed; normalise
            pages_url = ((tpl.get("pages") or {}).get("url") or pages_url).format(owner=owner, repo=repo)
    else:
        log("– GitHub Pages skipped (USE_PAGES=false)")

    # ---- Render ----
    render_info = None
    blueprint_url = f"https://render.com/deploy?repo=https://github.com/{repo_full}"
    if use_render:
        if not render_key:
            log("ℹ No RENDER_API_KEY secret — skipping automatic Render creation. Use the 1-click Deploy to Render Blueprint link instead (no key needed):")
            log(f"  {blueprint_url}")
        else:
            try:
                render_info = render_ensure_service(render_key, render_owner_id, render_name, region, repo_full, branch,
                                                    tpl, admin_token, hypixel_key)
            except Exception as exc:
                log(f"⚠ Render setup failed: {exc}")

    # ---- cron-job.org keep-alive ----
    cron_id = ""
    keepalive_url = (render_info or {}).get("url") or env("RENDER_URL")
    if use_cron and keepalive_url:
        if not cron_key:
            log("⚠ Keep-alive cron requested but CRONJOB_API_KEY secret is missing — skipped.")
        else:
            try:
                cron_id = cron_ensure_job(cron_key, keepalive_url)
            except Exception as exc:
                log(f"⚠ cron-job.org setup failed: {exc}")
    elif use_cron:
        log("– Keep-alive cron skipped (no Render URL — only Render free instances need it)")

    # ---- Cloudflare Worker ----
    worker_started = False
    worker_workflow = (tpl.get("worker") or {}).get("workflow")
    if use_worker and worker_workflow and cf_token and cf_account:
        proc = run(["gh", "workflow", "run", worker_workflow, "--repo", repo_full, "--ref", branch], check=False)
        worker_started = proc.returncode == 0
        log("✓ Cloudflare Worker deploy workflow started" if worker_started else f"⚠ Could not start {worker_workflow}: {proc.stderr.strip()[:160]}")
    elif use_worker:
        log("– Worker skipped (needs Cloudflare secrets + a worker-capable template)")

    # ---- credentials sheet → private repo ----
    creds_url = ""
    try:
        lines = [
            f"# Stackflow credentials — {site_name}",
            "",
            f"Created: {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime())}",
            "",
            "> ⚠ PRIVATE. Move these values into your password manager, then delete this repository.",
            "",
            "## Login / admin",
            f"- Admin username: `{admin_username}`",
            f"- Admin email: `{admin_email or '(not set)'}`",
            f"- Admin password / token (PITTOOL_ADMIN_TOKEN): `{admin_token}`",
            f"- Session secret: `{session_secret}`",
            f"- Password mode: {password_mode}",
            "",
            "## Where things live",
            f"- Repo: https://github.com/{repo_full}",
            f"- GitHub Pages: {pages_url or '(disabled)'}",
            f"- Render: {(render_info or {}).get('url') or ('(not created)' if not use_render else '(pending / check logs)')}",
            f"- Render dashboard: {(render_info or {}).get('dashboardUrl') or 'https://dashboard.render.com'}",
            f"- Worker: deployed by `{worker_workflow}` workflow" if worker_started else "- Worker: not deployed",
            f"- Keep-alive cron job: #{cron_id} (cron-job.org → https://console.cron-job.org/jobs)" if cron_id else "- Keep-alive cron job: not created",
            "",
            "## Secrets saved in the repo (GitHub → Settings → Secrets and variables → Actions)",
            "```",
            *[f"{k} = {('(set)' if k not in ('ADMIN_TOKEN', 'SESSION_SECRET') else v)}" for k, v in secrets_to_set.items()],
            "```",
            "",
            "## Next steps",
            "1. Save this file in a password manager.",
            "2. Delete this credentials repository (Settings → Delete this repository).",
            f"3. Open your site: {pages_url or ('https://github.com/' + repo_full)}",
            "4. Optional: set a custom domain, rotate tokens, enable Cloudflare Access — see the repo README / SECURITY.md.",
            "",
        ]
        creds_url = write_credentials_repo(owner, repo, "\n".join(lines))
        log(f"✓ Credentials written to private repo: {creds_url}")
    except Exception as exc:
        log(f"⚠ Could not write the private credentials repo: {exc}")

    # ---- summary (no secrets!) ----
    s = [
        f"# ✅ Stackflow finished — {site_name}",
        "",
        f"- **Repo:** https://github.com/{repo_full}",
        f"- **GitHub Pages:** {pages_url or '(disabled)'}",
        f"- **Render:** {(render_info or {}).get('url') or ('(not created)' if not use_render else (f'1-click Blueprint (no key): {blueprint_url}' if not render_key else '(see logs)'))}",
        f"- **Render dashboard:** {(render_info or {}).get('dashboardUrl') or 'https://dashboard.render.com'}",
        f"- **Cloudflare Worker:** {'workflow started — see Actions' if worker_started else 'not deployed'}",
        f"- **Keep-alive cron:** {'job #' + cron_id if cron_id else 'not created'}",
        f"- **🔐 Credentials (private repo):** {creds_url or '(not written — check logs)'}",
        "",
        "Move the credentials into a password manager and delete the credentials repo afterwards.",
        f"Admin username: `{admin_username}` · admin email: `{admin_email or '(not set)'}` · generated password: stored in the private credentials repo only.",
    ]
    if use_pages:
        s += ["", f"Pages takes ~30 s to build. Render’s first build takes ~1–2 minutes."]
    summary(s)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001
        log(f"ERROR: {exc}")
        raise SystemExit(1)
