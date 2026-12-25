/* Stackflow builder — creates a complete free website stack using the visitor's own tokens.
 * Everything runs in this browser (api.github.com / api.cloudflare.com) or in the new repo's
 * GitHub Actions workflows. Nothing is stored or sent to our servers. */
(function () {
  'use strict';
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const SOURCE_OWNER = 'BountyHunterCrypto';

  const TEMPLATES = {
    pittool: {
      templateRepo: 'PitTool', label: 'PitTool', defaultRepo: 'pittool-site', defaultSite: 'My PitTool',
      hasRender: true, hasWorker: true, setupWorkflow: 'stackflow-setup.yml', workerWorkflow: 'deploy-worker.yml',
      desc: 'Creates your own PitTool: static site on GitHub Pages, full Python backend on Render (free, kept alive by cron-job.org), and an always-on Cloudflare Worker + D1 backend. Includes the price calculator, Players hub, Year in the Pit, enchant guide and Stackflow Setup.',
    },
    'stackflow-site': {
      templateRepo: 'Stackflow', label: 'Stackflow website', defaultRepo: 'stackflow-site', defaultSite: 'My Stackflow',
      hasRender: false, hasWorker: false,
      desc: 'Creates your own copy of this Stackflow website on GitHub Pages (no server needed). Proves the tool can build itself.',
    },
  };

  const state = { generatedPw: '', credsText: '', lastRepo: null };

  /* ---------------- tiny helpers ---------------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function val(id) { const el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; }
  function checked(id) { const el = document.getElementById(id); return !!(el && el.checked); }
  function slugify(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60); }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function log(msg, kind) {
    const el = $('#log');
    if (!el) return;
    const t = new Date().toLocaleTimeString();
    const cls = kind === 'ok' ? 'ok' : kind === 'err' ? 'bad' : kind === 'warn' ? 'warn' : 'muted';
    el.innerHTML += '<div class="log-line"><span class="muted small">' + esc(t) + '</span> <span class="' + cls + '">' + msg + '</span></div>';
    el.scrollTop = el.scrollHeight;
  }
  function clearLog() { const el = $('#log'); if (el) el.innerHTML = ''; }

  /* ---------------- password generation ---------------- */
  function randomPassword(len) {
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const digits = '23456789';
    const syms = '!@#$%^&*-_=+';
    const all = lower + upper + digits + syms;
    const buf = new Uint32Array(len);
    crypto.getRandomValues(buf);
    const pick = (set, i) => set[buf[i] % set.length];
    const chars = [pick(lower, 0), pick(upper, 1), pick(digits, 2), pick(syms, 3)];
    for (let i = 4; i < len; i++) chars.push(pick(all, i));
    // shuffle
    for (let i = chars.length - 1; i > 0; i--) {
      const j = buf[i] % (i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  }
  function randomToken(bytes) {
    const b = new Uint8Array(bytes);
    crypto.getRandomValues(b);
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function passwordStrength(pw) {
    if (!pw) return '—';
    let score = 0;
    if (pw.length >= 8) score++;
    if (pw.length >= 12) score++;
    if (pw.length >= 16) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    return ['very weak', 'weak', 'okay', 'good', 'strong', 'very strong', 'excellent'][Math.min(score, 6)];
  }
  function currentPwMode() { const r = document.querySelector('input[name="pwMode"]:checked'); return r ? r.value : 'generate'; }
  function refreshPwUI() {
    const mode = currentPwMode();
    $('#pwCustomWrap').style.display = mode === 'custom' ? '' : 'none';
    $('#pwGenWrap').style.display = mode === 'generate' ? '' : 'none';
    if (mode === 'custom') $('#pwStrength').textContent = passwordStrength(val('customPw'));
  }
  function regenPw() {
    state.generatedPw = randomPassword(24);
    $('#genPw').textContent = state.generatedPw;
  }
  function chosenPassword() {
    if (currentPwMode() === 'custom') return val('customPw');
    return state.generatedPw;
  }

  /* ---------------- GitHub API ---------------- */
  async function ghApi(token, method, path, body) {
    const res = await fetch('https://api.github.com' + path, {
      method: method || 'GET',
      headers: Object.assign({
        'Authorization': 'Bearer ' + token,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      const msg = (data && data.message) ? data.message : ('HTTP ' + res.status);
      const err = new Error(msg);
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }

  /* ---------------- sealed-box secret encryption (tweetnacl from jsDelivr) ---------------- */
  let NACL_LOADING = null;
  function loadNacl() {
    if (window.nacl && window.nacl.box) return Promise.resolve(window.nacl);
    if (!NACL_LOADING) {
      NACL_LOADING = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/tweetnacl@1.0.3/nacl-fast.min.js';
        s.onload = () => (window.nacl && window.nacl.box) ? resolve(window.nacl) : reject(new Error('tweetnacl loaded but nacl.box is missing'));
        s.onerror = () => { NACL_LOADING = null; reject(new Error('Could not load tweetnacl (needed to encrypt GitHub secrets in the browser). Check your connection/ad-blocker and try again.')); };
        document.head.appendChild(s);
      });
    }
    return NACL_LOADING;
  }
  function b64ToBytes(b64) {
    const bin = atob(String(b64 || '').replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  async function ghEncryptSecret(nacl, value, pubKeyB64) {
    const pk = b64ToBytes(pubKeyB64);
    const msg = new TextEncoder().encode(value);
    const eph = nacl.box.keyPair();
    const nonce = new Uint8Array(nacl.box.nonceLength);
    const enc = nacl.box(msg, nonce, pk, eph.secretKey);
    const out = new Uint8Array(eph.publicKey.length + enc.length);
    out.set(eph.publicKey, 0);
    out.set(enc, eph.publicKey.length);
    return bytesToB64(out);
  }
  async function saveGhSecret(token, owner, repo, name, value) {
    const nacl = await loadNacl();
    const pk = await ghApi(token, 'GET', '/repos/' + owner + '/' + repo + '/actions/secrets/public-key');
    const enc = await ghEncryptSecret(nacl, value, pk.key);
    await ghApi(token, 'PUT', '/repos/' + owner + '/' + repo + '/actions/secrets/' + encodeURIComponent(name), { encrypted_value: enc, key_id: pk.key_id });
  }
  async function saveGhVariable(token, owner, repo, name, value) {
    try {
      await ghApi(token, 'POST', '/repos/' + owner + '/' + repo + '/actions/variables', { name: name, value: value });
    } catch (e) {
      if (e.status === 409) await ghApi(token, 'PATCH', '/repos/' + owner + '/' + repo + '/actions/variables/' + encodeURIComponent(name), { name: name, value: value });
      else throw e;
    }
  }
  async function cfApi(token, method, path, body) {
    const res = await fetch('https://api.cloudflare.com/client/v4' + path, {
      method: method || 'GET',
      headers: Object.assign({ 'Authorization': 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || (data && data.success === false)) {
      const msg = (data && data.errors && data.errors[0] && data.errors[0].message) || ('HTTP ' + res.status);
      const err = new Error(msg); err.status = res.status;
      throw err;
    }
    return data;
  }

  /* ---------------- UI events ---------------- */
  function onAppChange() {
    const tpl = TEMPLATES[val('appSelect')] || TEMPLATES.pittool;
    $('#appDesc').textContent = tpl.desc;
    const repoEl = $('#repoName');
    const siteEl = $('#siteName');
    const isDefault = !repoEl.dataset.touched || Object.values(TEMPLATES).some((t) => t.defaultRepo === repoEl.value);
    if (isDefault) repoEl.value = tpl.defaultRepo;
    const isSiteDefault = !siteEl.dataset.touched || Object.values(TEMPLATES).some((t) => t.defaultSite === siteEl.value);
    if (isSiteDefault) siteEl.value = tpl.defaultSite;
    const hasRender = tpl.hasRender;
    $('#useRender').disabled = !hasRender;
    $('#useCron').disabled = !hasRender;
    $('#useWorker').disabled = !tpl.hasWorker;
    if (!hasRender) { $('#useRender').checked = false; $('#useCron').checked = false; }
    if (!tpl.hasWorker) $('#useWorker').checked = false;
    document.querySelectorAll('#useRender, #useCron, #useWorker').forEach((cb) => { const sub = cb.closest('.stack-item').querySelector('.sub'); if (sub) sub.style.opacity = cb.checked ? '1' : '0.45'; });
  }

  async function verifyToken() {
    const token = val('ghToken');
    const out = $('#verifyOut');
    if (!token) { out.innerHTML = '<span class="bad">Enter a GitHub token first.</span>'; return null; }
    out.textContent = 'Checking…';
    const lines = [];
    let me = null;
    try {
      me = await ghApi(token, 'GET', '/user');
      lines.push('<span class="ok">✓ GitHub token valid — signed in as @' + esc(me.login) + '</span>');
      if (!$('#owner').value.trim()) $('#owner').placeholder = me.login + ' (your account)';
      if (!$('#adminUser').value.trim()) $('#adminUser').placeholder = me.login;
    } catch (e) {
      lines.push('<span class="bad">✗ GitHub token: ' + esc(e.message) + (e.status === 401 ? ' — token invalid or expired.' : '') + '</span>');
    }
    // Cloudflare token + D1 permission (both APIs allow browser CORS)
    const cfToken = val('cfToken'), cfAccount = val('cfAccount');
    if (cfToken && cfAccount) {
      try {
        await cfApi(cfToken, 'GET', '/user/tokens/verify');
        await cfApi(cfToken, 'GET', '/accounts/' + encodeURIComponent(cfAccount) + '/d1/database');
        lines.push('<span class="ok">✓ Cloudflare token valid + Account → D1 → Edit access confirmed</span>');
      } catch (e) {
        lines.push('<span class="bad">✗ Cloudflare token / D1: ' + esc(e.message) + ' — needs Workers Scripts:Edit + Account → D1 → Edit (and the right Account ID)</span>');
      }
    } else if (cfToken || cfAccount) {
      lines.push('<span class="warn">⚠ Cloudflare needs BOTH the API token and the Account ID</span>');
    }
    // cron-job.org key (CORS allowed)
    const cronKey = val('cronKey');
    if (cronKey) {
      try {
        const r = await fetch('https://api.cron-job.org/jobs', { headers: { Authorization: 'Bearer ' + cronKey } });
        if (r.ok) lines.push('<span class="ok">✓ cron-job.org API key valid</span>');
        else lines.push('<span class="bad">✗ cron-job.org API key rejected (HTTP ' + r.status + ') — copy it from console.cron-job.org → Settings</span>');
      } catch (e) {
        lines.push('<span class="warn">⚠ Could not check the cron-job.org key from this browser (' + esc(e.message) + ') — it will be verified by the workflow.</span>');
      }
    }
    if (val('renderKey')) lines.push('<span class="muted">ℹ Render API key: Render blocks browser calls (no CORS) — it is verified automatically by the Stackflow Setup workflow before anything is created; an invalid key is skipped and you get a 1-click Blueprint link instead.</span>');
    out.innerHTML = lines.join('<br>');
    return me;
  }

  async function ensureRepo(token, owner, repo, tpl) {
    const srcOwner = SOURCE_OWNER;
    const srcRepo = tpl.templateRepo;
    let existing = null;
    try { existing = await ghApi(token, 'GET', '/repos/' + owner + '/' + repo); } catch (e) { existing = null; }
    if (existing && existing.id) {
      const canPush = existing.permissions && existing.permissions.push;
      if (!canPush) throw new Error('Repo ' + owner + '/' + repo + ' already exists but your token cannot push to it. Choose a different repository name or use an owner you control.');
      log('✓ Reusing existing repo ' + esc(owner + '/' + repo) + '.', 'ok');
      return existing;
    }
    log('Creating ' + esc(owner + '/' + repo) + ' from template ' + esc(srcOwner + '/' + srcRepo) + '…', 'muted');
    let created = null;
    try {
      created = await ghApi(token, 'POST', '/repos/' + srcOwner + '/' + srcRepo + '/generate', {
        owner: owner, name: repo, description: tpl.label + ' — built with Stackflow', private: false, include_all_branches: false,
      });
    } catch (e) {
      log('Template generate not available (' + esc(e.message) + ') — falling back to fork…', 'warn');
      const fork = await ghApi(token, 'POST', '/repos/' + srcOwner + '/' + srcRepo + '/forks', {});
      let fOwner = (fork.owner && fork.owner.login) || '';
      let fName = fork.name || srcRepo;
      const me = await ghApi(token, 'GET', '/user');
      if (fOwner && fOwner.toLowerCase() !== String(me.login).toLowerCase()) {
        throw new Error('Fork was created under ' + fOwner + '/' + fName + ' — set Owner to ' + fOwner + ' and Repository to ' + fName + ' and run again.');
      }
      for (let i = 0; i < 20; i++) { await sleep(1500); try { const cur = await ghApi(token, 'GET', '/repos/' + owner + '/' + fName); if (cur && cur.id) break; } catch (e2) { /* wait */ } }
      if (fName !== repo) {
        try { await ghApi(token, 'PATCH', '/repos/' + owner + '/' + fName, { name: repo }); fName = repo; log('Renamed fork → ' + esc(repo), 'ok'); }
        catch (e3) { throw new Error('Could not rename fork ' + fName + ' to ' + repo + ': ' + e3.message); }
      }
    }
    // wait until files exist on the branch
    for (let i = 0; i < 30; i++) {
      await sleep(1500);
      try {
        const contents = await ghApi(token, 'GET', '/repos/' + owner + '/' + repo + '/contents');
        if (Array.isArray(contents) && contents.length) { log('✓ Repo created: ' + esc(owner + '/' + repo) + ' (' + contents.length + ' files).', 'ok'); return created || { full_name: owner + '/' + repo }; }
      } catch (e) { /* keep waiting */ }
    }
    throw new Error('Repo ' + owner + '/' + repo + ' was created but has no files yet — open GitHub in a few seconds and run again (it will reuse the repo).');
  }

  /* Rename the Render service in render.yaml so a 1-click Blueprint deploy on render.com/deploy never
     collides with the original repo's globally-unique onrender.com name. */
  async function patchRenderYamlName(token, owner, repo, newName) {
    try {
      const f = await ghApi(token, 'GET', '/repos/' + owner + '/' + repo + '/contents/render.yaml');
      if (!f || !f.content) return false;
      const text = atob(String(f.content).replace(/\s+/g, ''));
      const patched = text.replace(/^(\s*name:\s*).*$/m, '$1' + newName);
      if (patched === text) return true;
      await ghApi(token, 'PUT', '/repos/' + owner + '/' + repo + '/contents/render.yaml', {
        message: 'Stackflow: unique Render service name', content: bytesToB64(new TextEncoder().encode(patched)), sha: f.sha, branch: 'main',
      });
      return true;
    } catch (e) { return false; }
  }

  function buildCredsSheet(ctx) {
    const L = [];
    L.push('STACKFLOW CREDENTIALS — ' + ctx.siteName);
    L.push('==================================================');
    L.push('Created: ' + new Date().toISOString());
    L.push('');
    L.push('>> KEEP THIS PRIVATE. Save it in your password manager, then delete this file.');
    L.push('');
    L.push('ADMIN LOGIN');
    L.push('  Username : ' + ctx.adminUser);
    L.push('  Email    : ' + (ctx.adminEmail || '(not set)'));
    L.push('  Password : ' + ctx.adminToken + '   (stored as ADMIN_TOKEN / PITTOOL_ADMIN_TOKEN)');
    L.push('  Session  : ' + ctx.sessionSecret + '   (stored as SESSION_SECRET)');
    L.push('  Password source: ' + (ctx.pwMode === 'custom' ? 'your own password' : 'auto-generated (24 chars)'));
    L.push('');
    L.push('WHERE THINGS LIVE');
    L.push('  Repo          : https://github.com/' + ctx.owner + '/' + ctx.repo);
    L.push('  GitHub Actions: https://github.com/' + ctx.owner + '/' + ctx.repo + '/actions');
    L.push('  Site (Pages)  : ' + (ctx.pagesUrl || '(disabled)'));
    if (ctx.renderUrl) L.push('  Render        : ' + ctx.renderUrl);
    if (ctx.workerUrl) L.push('  Worker        : ' + ctx.workerUrl);
    L.push('');
    L.push('SECRETS SAVED IN THE REPO (GitHub → Settings → Secrets and variables → Actions)');
    ctx.secrets.forEach((s) => L.push('  ' + s.name + ' = ' + s.value));
    L.push('');
    L.push('NEXT STEPS');
    L.push('  1. Save this file in your password manager (Bitwarden / 1Password / etc.).');
    L.push('  2. Delete the downloaded file from this device.');
    L.push('  3. Open your site and enjoy. Every push to main auto-deploys.');
    L.push('  4. Optional: rotate tokens, set a custom domain, enable Cloudflare Access.');
    return L.join('\n');
  }

  async function createStack() {
    const btn = $('#runBtn');
    clearLog();
    $('#results').innerHTML = '';
    $('#credsCard').style.display = 'none';
    state.credsText = '';

    const token = val('ghToken');
    const tpl = TEMPLATES[val('appSelect')] || TEMPLATES.pittool;
    const branch = val('branch') || 'main';
    let repo = slugify(val('repoName'));
    const siteName = val('siteName') || tpl.defaultSite;
    const adminEmail = val('adminEmail');
    const renderKey = val('renderKey');
    const cronKey = val('cronKey');
    const cfToken = val('cfToken');
    const cfAccount = val('cfAccount');
    const hypixelKey = val('hypixelKey');
    const renderName = slugify(val('renderName') || repo);
    const renderRegion = val('renderRegion') || 'oregon';
    const useRender = tpl.hasRender && checked('useRender');
    const useCron = tpl.hasRender && checked('useCron');
    const useWorker = tpl.hasWorker && checked('useWorker');

    if (!token) { log('Enter your GitHub token first (step 2).', 'err'); return; }
    if (!repo) { log('Enter a repository name (step 2).', 'err'); return; }
    const pwMode = currentPwMode();
    const adminToken = chosenPassword();
    if (!adminToken) { log('Enter a custom password or switch to auto-generate.', 'err'); return; }
    if (pwMode === 'custom' && adminToken.length < 8) { log('Custom password should be at least 8 characters.', 'err'); return; }
    // Render API key is OPTIONAL: without it we show the 1-click Deploy to Render Blueprint link instead.
    if (useCron && !cronKey && useRender && renderKey) { log('Keep-alive cron is ticked but no cron-job.org API key was entered — the cron job will be skipped.', 'warn'); }
    if (useWorker && (!cfToken || !cfAccount)) { log('Cloudflare Worker is ticked — both the Cloudflare API token and Account ID are required.', 'err'); return; }

    btn.disabled = true;
    const links = [];
    let workerUrl = '';
    try {
      log('1/8 · Checking GitHub token…', 'muted');
      const me = await ghApi(token, 'GET', '/user');
      const owner = slugify(val('owner')) || me.login;
      const adminUser = val('adminUser') || me.login;
      log('✓ Signed in as @' + esc(me.login) + ' · target owner: ' + esc(owner) + '.', 'ok');

      log('2/8 · Creating repository ' + esc(owner + '/' + repo) + ' from the ' + esc(tpl.label) + ' template…', 'muted');
      await ensureRepo(token, owner, repo, tpl);
      state.lastRepo = { owner: owner, repo: repo, branch: branch };
      const repoBase = 'https://github.com/' + owner + '/' + repo;
      links.push({ title: 'New repository', url: repoBase, note: 'Your copy — auto-deploys on every push.' });
      if (tpl.hasRender) {
        const uniqueRenderName = renderName || repo;
        const patched = await patchRenderYamlName(token, owner, repo, uniqueRenderName);
        log(patched ? '✓ render.yaml service name set to “' + esc(uniqueRenderName) + '” (so a Blueprint deploy never collides).' : 'ℹ Could not patch render.yaml automatically — rename its service name before using a Blueprint deploy.', patched ? 'ok' : 'warn');
      }

      log('3/8 · Generating secrets (in this browser only)…', 'muted');
      const sessionSecret = randomToken(48);
      const secrets = [
        { name: 'ADMIN_TOKEN', value: adminToken },
        { name: 'SESSION_SECRET', value: sessionSecret },
      ];
      if (useRender) secrets.push({ name: 'RENDER_API_KEY', value: renderKey });
      if (useCron) secrets.push({ name: 'CRONJOB_API_KEY', value: cronKey });
      if (useWorker) { secrets.push({ name: 'CLOUDFLARE_API_TOKEN', value: cfToken }); secrets.push({ name: 'CLOUDFLARE_ACCOUNT_ID', value: cfAccount }); }
      if (hypixelKey) secrets.push({ name: 'HYPIXEL_API_KEY', value: hypixelKey });
      log('✓ ' + (pwMode === 'custom' ? 'Using your own password as ADMIN_TOKEN' : 'Generated a strong 24-char admin password') + ' + random SESSION_SECRET.', 'ok');

      log('4/8 · Saving ' + secrets.length + ' encrypted secrets + variables into ' + esc(owner + '/' + repo) + '…', 'muted');
      for (const s of secrets) {
        try { await saveGhSecret(token, owner, repo, s.name, s.value); log('✓ Secret ' + s.name + ' saved.', 'ok'); }
        catch (e) { log('✗ Could not save ' + s.name + ': ' + esc(e.message) + (e.status === 403 ? ' — token needs repo + workflow scopes.' : ''), 'err'); }
      }
      for (const v of [['SITE_NAME', siteName], ['ADMIN_EMAIL', adminEmail], ['ADMIN_USERNAME', adminUser], ['STACKFLOW_APP', val('appSelect')]]) {
        try { await saveGhVariable(token, owner, repo, v[0], v[1]); } catch (e) { log('⚠ Could not save variable ' + v[0] + ': ' + esc(e.message), 'warn'); }
      }
      log('✓ Variables saved (SITE_NAME, ADMIN_EMAIL, ADMIN_USERNAME).', 'ok');

      log('5/8 · Enabling GitHub Pages (branch ' + esc(branch) + ', folder /docs)…', 'muted');
      const pagesGuess = 'https://' + owner.toLowerCase() + '.github.io/' + repo + '/';
      let pagesUrl = pagesGuess;
      try {
        const pg = await ghApi(token, 'POST', '/repos/' + owner + '/' + repo + '/pages', { source: { branch: branch, path: '/docs' } });
        pagesUrl = (pg && pg.html_url) || pagesGuess;
        log('✓ GitHub Pages enabled → ' + esc(pagesUrl), 'ok');
      } catch (e) {
        if (e.status === 409) log('✓ GitHub Pages already enabled → ' + esc(pagesUrl), 'ok');
        else log('⚠ Could not enable Pages automatically: ' + esc(e.message) + ' (enable it in Settings → Pages → branch ' + esc(branch) + ', folder /docs).', 'warn');
      }
      try { await ghApi(token, 'POST', '/repos/' + owner + '/' + repo + '/pages/builds', {}); } catch (e) { /* ignore */ }
      links.push({ title: 'GitHub Pages site (static)', url: pagesUrl, note: 'Live in ~30 seconds. Rebuilds automatically on every push.' });

      log('6/8 · Triggering backend workflows in your repo…', 'muted');
      const dispatch = async (file, label, inputs) => {
        try {
          const body = { ref: branch };
          if (inputs) body.inputs = inputs;
          await ghApi(token, 'POST', '/repos/' + owner + '/' + repo + '/actions/workflows/' + file + '/dispatches', body);
          log('✓ ' + label + ' started (' + file + ').', 'ok');
          return true;
        } catch (e) {
          log('⚠ Could not start ' + label + ': ' + esc(e.message) + ' — you can run it from the repo Actions tab.', 'warn');
          return false;
        }
      };
      let renderUrl = '';
      const canAutoRender = useRender && !!renderKey;
      if (tpl.hasRender && canAutoRender) {
        const wantCronNow = useCron && !!cronKey;
        const inputs = {
          create_render: 'true',
          render_service_name: renderName || repo,
          render_region: renderRegion,
          render_url: 'https://' + (renderName || repo) + '.onrender.com',
          create_cron: wantCronNow ? 'true' : 'false',
        };
        const ok = await dispatch(tpl.setupWorkflow, 'Stackflow Setup (Render service' + (wantCronNow ? ' + keep-alive cron' : '') + ')', inputs);
        renderUrl = 'https://' + (renderName || repo) + '.onrender.com';
        links.push({ title: 'Render backend' + (ok ? ' (building now)' : ''), url: renderUrl, note: ok ? 'Created by your repo\'s Stackflow Setup workflow — first build ~1–2 min. Admin endpoint locked with PITTOOL_ADMIN_TOKEN.' : 'Run the Stackflow Setup workflow in your repo Actions tab.' });
      } else if (tpl.hasRender && useRender) {
        log('ℹ No Render API key — skipping automatic Render creation. Use the 1-click “Deploy to Render” Blueprint link in the results below (no key needed).', 'warn');
        links.push({ title: '🟣 Deploy Render — 1-click Blueprint (no API key needed)', url: 'https://render.com/deploy?repo=' + encodeURIComponent('https://github.com/' + owner + '/' + repo), note: 'Opens Render with your repo selected → click “Deploy Blueprint”. Free plan; Render generates PITTOOL_ADMIN_TOKEN itself. (Connect GitHub in Render → Account Settings → GitHub first.)' });
        links.push({ title: 'Render dashboard', url: 'https://dashboard.render.com/', note: 'After the Blueprint deploy, copy your service URL from here. Keep it awake with the keepalive/ Worker (npx wrangler deploy) or cron-job.org.' });
      }
      if (tpl.hasRender && useCron && !canAutoRender) log('– Keep-alive cron skipped (it is created automatically only when Stackflow creates the Render service with a Render API key).', 'muted');
      if (useWorker) {
        const ok = await dispatch(tpl.workerWorkflow, 'Deploy Cloudflare Worker + D1');
        try {
          const sd = await cfApi(cfToken, 'GET', '/accounts/' + encodeURIComponent(cfAccount) + '/workers/subdomain');
          const sub = sd && sd.result && sd.result.subdomain;
          if (sub) { workerUrl = 'https://pittool.' + sub + '.workers.dev'; links.push({ title: 'Cloudflare Worker + D1 (always on)', url: workerUrl, note: 'Never sleeps. First deploy creates the pittool-db D1 database automatically.' }); }
        } catch (e) { log('– Could not read your workers.dev subdomain from the browser — check the workflow log for the Worker URL.', 'warn'); }
        if (!ok) links.push({ title: 'Actions → Deploy Cloudflare Worker', url: repoBase + '/actions/workflows/' + tpl.workerWorkflow, note: 'Run it manually if the dispatch failed.' });
      }

      log('7/8 · Writing your credentials sheet…', 'muted');
      const ctx = {
        siteName: siteName, adminEmail: adminEmail, adminUser: adminUser, adminToken: adminToken, sessionSecret: sessionSecret,
        pwMode: pwMode, owner: owner, repo: repo, pagesUrl: pagesUrl, renderUrl: renderUrl, workerUrl: workerUrl, secrets: secrets,
      };
      state.credsText = buildCredsSheet(ctx);
      $('#credsText').textContent = state.credsText;
      $('#credsCard').style.display = '';
      log('✓ Credentials sheet ready below — download it and store it safely (it is never uploaded).', 'ok');

      log('8/8 · Done! Backend builds run in your repo Actions — watch them here: ' + esc(repoBase + '/actions'), 'ok');
      links.push({ title: 'GitHub Actions runs', url: repoBase + '/actions', note: 'Live progress of Pages / Render / Worker builds.' });
      if (tpl.hasRender) links.push({ title: 'Stackflow Setup workflow runs', url: repoBase + '/actions/workflows/' + tpl.setupWorkflow, note: 'Shows the final Render URL in its summary.' });
      const res = $('#results');
      res.innerHTML = '<div class="results">' + links.map((l) =>
        '<a class="result-card" href="' + esc(l.url) + '" target="_blank" rel="noopener"><div class="result-title">' + esc(l.title) + '</div><div class="result-url">' + esc(l.url) + '</div>' + (l.note ? '<div class="muted small">' + esc(l.note) + '</div>' : '') + '</a>').join('') + '</div>';
    } catch (e) {
      log('Setup stopped: ' + esc(e.message) + (e.status === 401 ? ' — GitHub token invalid/expired.' : e.status === 403 ? ' — token lacks permissions (classic PAT needs repo + workflow scopes).' : ''), 'err');
    } finally {
      btn.disabled = false;
    }
  }

  function downloadCreds() {
    if (!state.credsText) return;
    const blob = new Blob([state.credsText], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const name = 'stackflow-credentials-' + ((state.lastRepo && state.lastRepo.repo) || 'site') + '.txt';
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    log('Downloaded ' + esc(name) + ' — store it in your password manager, then delete the file.', 'ok');
  }

  function init() {
    regenPw();
    onAppChange();
    refreshPwUI();
    $('#appSelect').addEventListener('change', onAppChange);
    $('#repoName').addEventListener('input', (e) => { e.target.dataset.touched = '1'; });
    $('#siteName').addEventListener('input', (e) => { e.target.dataset.touched = '1'; });
    $$('input[name="pwMode"]').forEach((r) => r.addEventListener('change', refreshPwUI));
    $('#customPw').addEventListener('input', () => { $('#pwStrength').textContent = passwordStrength(val('customPw')); });
    $('#regenPw').onclick = () => { regenPw(); log('Generated a new strong password (not yet saved anywhere).', 'muted'); };
    $('#copyPw').onclick = async () => { try { await navigator.clipboard.writeText(state.generatedPw); log('Password copied to clipboard.', 'ok'); } catch (e) { log('Copy failed — select the password manually.', 'warn'); } };
    $('#verifyBtn').onclick = verifyToken;
    $('#runBtn').onclick = createStack;
    $('#downloadCreds').onclick = downloadCreds;
    $('#copyCreds').onclick = async () => { try { await navigator.clipboard.writeText(state.credsText); log('Credentials copied to clipboard.', 'ok'); } catch (e) { log('Copy failed — select the text manually.', 'warn'); } };
    $('#clearBtn').onclick = () => {
      ['ghToken', 'renderKey', 'cronKey', 'cfToken', 'cfAccount', 'hypixelKey', 'customPw'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
      state.credsText = ''; state.lastRepo = null;
      $('#credsCard').style.display = 'none'; $('#results').innerHTML = ''; $('#verifyOut').textContent = '';
      regenPw(); refreshPwUI(); clearLog();
      log('Cleared all secrets and results from this page.', 'muted');
    };
    $$('#useRender, #useCron, #useWorker').forEach((cb) => cb.addEventListener('change', () => { const sub = cb.closest('.stack-item').querySelector('.sub'); if (sub) sub.style.opacity = cb.checked ? '1' : '0.45'; }));
    $$('#useRender, #useCron, #useWorker').forEach((cb) => { const sub = cb.closest('.stack-item').querySelector('.sub'); if (sub) sub.style.opacity = cb.checked ? '1' : '0.45'; });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
