/*
 * Canvas Course Content Downloader — bookmarklet source (v1.4)
 * Lake Michigan College · lmc.instructure.com
 *
 * Downloads a course's published Files and Pages into one ZIP, organized by Module:
 *   <Course>/01 - <Module>/01 - <file or page>.pdf
 *   <Course>/Module Links.html                            (external URLs, LTI tools, embedded media)
 *   <Course>/_Download Report.txt                         (skipped / failed items)
 * Quizzes, Discussions and Assignments are left out on purpose.
 * Files and Pages are included ONLY when they are published AND placed in a published module item.
 * Nothing outside the Modules is downloaded (no "Other Course Files" / "Other Pages").
 * The "LMC Student Resources" module (any year suffix, e.g. "LMC Student Resources 25-26") is never downloaded.
 *
 * Libraries (loaded at run time from cdn.jsdelivr.net):
 *   JSZip 3.10.1 (required) · pdfmake 0.2.23 + html-to-pdfmake 3.0.0 (Pages → PDF; falls back to HTML)
 */
(async () => {
  'use strict';

  /* ---------- setup ---------- */
  const m = location.pathname.match(/\/courses\/(\d+)/);
  if (!m) { alert('Course Downloader: open a Canvas course first (any page inside the course), then click the bookmarklet again.'); return; }
  if (window.__ccdRunning) { alert('Course Downloader is already running in this tab.'); return; }
  window.__ccdRunning = true;

  const COURSE_ID = m[1];
  const ORIGIN = location.origin;
  const API = ORIGIN + '/api/v1';
  const CDN = 'https://cdn.jsdelivr.net/npm/';
  const LIBS = {
    jszip: CDN + 'jszip@3.10.1/dist/jszip.min.js',
    pdfmake: CDN + 'pdfmake@0.2.23/build/pdfmake.min.js',
    vfs: CDN + 'pdfmake@0.2.23/build/vfs_fonts.js',
    h2p: CDN + 'html-to-pdfmake@3.0.0/browser.js'
  };
  const CONCURRENCY = 3;        // simultaneous file downloads
  const PAGE_CONCURRENCY = 4;   // pages prepared (fetched + images loaded) at the same time
  let cancelled = false;

  /* ---------- small helpers ---------- */
  const pad = n => String(n).padStart(2, '0');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clean = (s, max = 100) => {
    let t = String(s || 'Untitled').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
    if (t.length > max) t = t.slice(0, max).trim();
    return t || 'Untitled';
  };
  const mb = b => (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB';
  const isPub = o => o && o.published !== false;
  const fileIsPub = f => f && !f.locked && !f.hidden && !f.hidden_for_user;

  // Keeps file names unique inside each folder of the ZIP
  const used = new Set();
  function uniquePath(folder, name) {
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    let p = folder + '/' + name, i = 2;
    while (used.has(p.toLowerCase())) p = folder + '/' + base + ' (' + i++ + ')' + ext;
    used.add(p.toLowerCase());
    return p;
  }

  async function api(path) {
    let url = path.startsWith('http') ? path : API + path, all = null;
    while (url) {
      const r = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (!r.ok) throw new Error(r.status + ' ' + r.statusText + ' — ' + url.replace(ORIGIN, ''));
      const j = JSON.parse((await r.text()).replace(/^while\(1\);/, ''));
      if (!Array.isArray(j)) return j;
      all = (all || []).concat(j);
      const link = r.headers.get('Link') || '';
      const next = link.split(',').find(s => /rel="next"/.test(s));
      url = next ? next.match(/<([^>]+)>/)[1] : null;
    }
    return all || [];
  }

  async function getBlob(url) {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) throw new Error(r.status + ' ' + r.statusText);
    return r.blob();
  }

  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length && !cancelled) { const idx = i++; await fn(items[idx], idx); }
    }));
  }

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = res;
      s.onerror = () => rej(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  // Canvas pages can expose an AMD "define"; hide it so the libraries attach to window.
  async function loadLibs() {
    const saved = window.define;
    try { window.define = undefined; } catch (e) { /* ignore */ }
    let pdfOK = true;
    try {
      if (!window.JSZip) await loadScript(LIBS.jszip);
      try {
        if (!window.pdfMake) await loadScript(LIBS.pdfmake);
        if (!(window.pdfMake && pdfMake.vfs && Object.keys(pdfMake.vfs).length)) await loadScript(LIBS.vfs);
        if (!window.htmlToPdfmake) await loadScript(LIBS.h2p);
        pdfOK = !!(window.pdfMake && window.htmlToPdfmake);
      } catch (e) { pdfOK = false; }
    } finally {
      try { window.define = saved; } catch (e) { /* ignore */ }
    }
    if (!window.JSZip) throw new Error('CDN_BLOCKED');
    return pdfOK;
  }

  /* ---------- panel UI ---------- */
  const ui = document.createElement('div');
  ui.id = 'ccd-panel';
  ui.innerHTML = `
  <style>
    #ccd-panel{position:fixed;right:20px;bottom:20px;width:440px;max-height:80vh;z-index:2147483000;background:#fff;color:#2d3b45;
      border:1px solid #c7cdd1;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.25);font:14px/1.4 "Lato","Helvetica Neue",Arial,sans-serif;display:flex;flex-direction:column}
    #ccd-panel .h{background:#003865;color:#fff;padding:10px 14px;border-radius:10px 10px 0 0;display:flex;justify-content:space-between;align-items:center;font-weight:700}
    #ccd-panel .h button{background:none;border:0;color:#fff;font-size:20px;cursor:pointer;line-height:1}
    #ccd-panel .b{padding:12px 14px;overflow:auto}
    #ccd-panel .st{font-weight:700;margin-bottom:6px}
    #ccd-panel .bar{height:8px;background:#e8eaec;border-radius:4px;overflow:hidden;margin:6px 0 10px}
    #ccd-panel .bar i{display:block;height:100%;width:0;background:#0770a3;transition:width .2s}
    #ccd-panel .log{font:12px/1.35 Menlo,Consolas,monospace;background:#f5f5f5;border-radius:6px;padding:8px;max-height:180px;overflow:auto;white-space:pre-wrap}
    #ccd-panel .log .w{color:#a35200}#ccd-panel .log .e{color:#c4161c}
    #ccd-panel .q{border:1px solid #c7cdd1;border-radius:8px;padding:10px;margin:8px 0;background:#fafbfc}
    #ccd-panel .q table{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px}
    #ccd-panel .q td{padding:2px 4px;border-top:1px solid #eee}#ccd-panel .q td:last-child{text-align:right;white-space:nowrap}
    #ccd-panel input[type=number]{width:80px;padding:4px;border:1px solid #c7cdd1;border-radius:4px}
    #ccd-panel .btns{display:flex;gap:8px;justify-content:flex-end;margin-top:10px}
    #ccd-panel .btns button{padding:7px 14px;border-radius:5px;border:1px solid #c7cdd1;background:#f5f5f5;cursor:pointer;font-weight:700}
    #ccd-panel .btns .go{background:#0770a3;border-color:#0770a3;color:#fff}
    #ccd-panel .warn{color:#a35200;font-weight:700}
  </style>
  <div class="h"><span>Course Downloader</span><button title="Cancel and close">×</button></div>
  <div class="b"><div class="st">Starting…</div><div class="bar"><i></i></div><div class="ask"></div><div class="log"></div></div>`;
  document.body.appendChild(ui);
  const $st = ui.querySelector('.st'), $bar = ui.querySelector('.bar i'), $log = ui.querySelector('.log'), $ask = ui.querySelector('.ask');
  const status = t => { $st.textContent = t; };
  const progress = (a, b) => { $bar.style.width = (b ? Math.round(100 * a / b) : 0) + '%'; };
  const log = (t, cls) => { const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = t; $log.appendChild(d); $log.scrollTop = $log.scrollHeight; };
  const finish = () => { window.__ccdRunning = false; };
  ui.querySelector('.h button').onclick = () => { cancelled = true; ui.remove(); finish(); };

  const report = { skippedLarge: [], failed: [], pdfFallback: [], unpublished: 0 };

  try {
    /* ---------- 1. libraries ---------- */
    status('Loading helper libraries…');
    let pdfOK;
    try { pdfOK = await loadLibs(); }
    catch (e) {
      status('Could not load the ZIP library.');
      log('The browser blocked scripts from cdn.jsdelivr.net (Canvas security / CSP setting or a network filter).', 'e');
      log('Fix: in Canvas Admin → Settings → Security, add cdn.jsdelivr.net to the allowed domains, or try a different network.', 'e');
      finish(); return;
    }
    if (!pdfOK) log('PDF library blocked — Pages will be saved as HTML instead of PDF.', 'w');

    /* ---------- 2. catalog the course ---------- */
    status('Reading course structure…');
    const course = await api('/courses/' + COURSE_ID);
    const ROOT = clean((course.course_code ? course.course_code + ' - ' : '') + course.name, 120);
    log('Course: ' + course.name);

    const [modules, files, folders] = await Promise.all([
      api('/courses/' + COURSE_ID + '/modules?per_page=100'),
      api('/courses/' + COURSE_ID + '/files?per_page=100').catch(e => { log('Files list unavailable: ' + e.message, 'w'); return []; }),
      api('/courses/' + COURSE_ID + '/folders?per_page=100').catch(() => [])
    ]);
    for (const mod of modules) mod.items = await api('/courses/' + COURSE_ID + '/modules/' + mod.id + '/items?per_page=100');
    log(modules.length + ' modules, ' + files.length + ' files found.');

    // Folder visibility (a file inside a hidden/unpublished folder counts as unpublished)
    const folderById = new Map(folders.map(f => [f.id, f]));
    const folderHidden = id => { let f = folderById.get(id); while (f) { if (f.locked || f.hidden || f.hidden_for_user) return true; f = folderById.get(f.parent_folder_id); } return false; };
    const fileById = new Map(files.map(f => [f.id, f]));
    const filePublished = f => fileIsPub(f) && !folderHidden(f.folder_id);

    /* ---------- 3. build the plan ---------- */
    const tasks = [];                 // {kind:'file'|'page', path, ...}
    const linkRows = [];              // {module, type, title, url, canvasUrl}
    let modNum = 0;

    // Never download the "LMC Student Resources" module (with or without a year at the end, e.g. "25-26").
    const EXCLUDED_MODULE = /^\s*LMC\s+Student\s+Resources(?![a-z])/i;
    const excludedMods = modules.filter(mod => EXCLUDED_MODULE.test(mod.name || ''));
    for (const mod of excludedMods) log('Skipping module: ' + mod.name);

    for (const mod of modules) {
      if (excludedMods.includes(mod)) continue;
      if (!isPub(mod)) { report.unpublished++; continue; }
      const folder = ROOT + '/' + pad(++modNum) + ' - ' + clean(mod.name);
      let itemNum = 0;
      for (const it of mod.items || []) {
        if (!isPub(it)) { if (/^(File|Page|ExternalUrl|ExternalTool)$/.test(it.type)) report.unpublished++; continue; }
        if (it.type === 'File') {
          let f = fileById.get(it.content_id);
          if (!f) { try { f = await api('/courses/' + COURSE_ID + '/files/' + it.content_id); fileById.set(f.id, f); } catch (e) { report.failed.push(it.title + ' — file details unavailable (' + e.message + ')'); continue; } }
          if (!filePublished(f)) { report.unpublished++; continue; }
          tasks.push({ kind: 'file', file: f, path: uniquePath(folder, pad(++itemNum) + ' - ' + clean(f.display_name, 140)) });
        } else if (it.type === 'Page') {
          tasks.push({ kind: 'page', pageUrl: it.page_url, title: it.title, folder, prefix: pad(++itemNum) + ' - ' });
        } else if (it.type === 'ExternalUrl' || it.type === 'ExternalTool') {
          linkRows.push({ module: mod.name, type: it.type === 'ExternalUrl' ? 'Web link' : 'External tool (LTI)', title: it.title, url: it.external_url || it.url || '', canvasUrl: it.html_url || '' });
        }
      }
    }

    /* ---------- 4. ask about size ---------- */
    const fileTasks = tasks.filter(t => t.kind === 'file'), pageTasks = tasks.filter(t => t.kind === 'page');
    const total = fileTasks.reduce((s, t) => s + (t.file.size || 0), 0);
    const biggest = fileTasks.slice().sort((a, b) => (b.file.size || 0) - (a.file.size || 0)).slice(0, 8);
    status('Ready to download');
    const limitMB = await new Promise(resolve => {
      $ask.innerHTML = `<div class="q">
        <div><b>${fileTasks.length}</b> files (<b>${mb(total)}</b>), <b>${pageTasks.length}</b> pages → ${pdfOK ? 'PDF' : 'HTML'}, <b>${linkRows.length}</b> module links.</div>
        ${report.unpublished ? `<div style="font-size:12px;color:#555">${report.unpublished} unpublished/hidden item(s) will be left out.</div>` : ''}
        ${total > 1.5 * 1073741824 ? '<div class="warn">Over 1.5 GB — the browser may run out of memory. Consider a size limit.</div>' : ''}
        ${biggest.length ? '<div style="margin-top:6px;font-size:12px">Largest files:</div><table>' + biggest.map(t => `<tr><td>${esc(t.file.display_name)}</td><td>${mb(t.file.size || 0)}</td></tr>`).join('') + '</table>' : ''}
        <div style="margin-top:10px">Skip files larger than <input type="number" min="1" placeholder="no limit"> MB</div>
        <div class="btns"><button class="no">Cancel</button><button class="go">Start download</button></div></div>`;
      $ask.querySelector('.no').onclick = () => resolve(null);
      $ask.querySelector('.go').onclick = () => { const v = parseFloat($ask.querySelector('input').value); resolve(v > 0 ? v : Infinity); };
    });
    $ask.innerHTML = '';
    if (limitMB === null) { status('Cancelled.'); finish(); return; }

    /* ---------- 5. download ---------- */
    const zip = new JSZip();
    let done = 0;
    const steps = tasks.length;
    const tick = () => progress(++done, steps);
    const embeds = [];

    status('Downloading files and converting pages…');
    const downloadFiles = () => pool(fileTasks, CONCURRENCY, async t => {
      const f = t.file, rel = t.path.slice(ROOT.length + 1);
      if ((f.size || 0) > limitMB * 1048576) { report.skippedLarge.push(rel + ' (' + mb(f.size) + ')'); log('Skipped (too large): ' + f.display_name, 'w'); tick(); return; }
      try {
        const url = f.url || (ORIGIN + '/courses/' + COURSE_ID + '/files/' + f.id + '/download?download_frd=1');
        zip.file(t.path, await getBlob(url), { binary: true });
        log('✓ ' + f.display_name);
      } catch (e) {
        report.failed.push(rel + ' — ' + e.message + ' — ' + ORIGIN + '/courses/' + COURSE_ID + '/files/' + f.id);
        log('✗ ' + f.display_name + ' (' + e.message + ')', 'e');
      }
      tick();
    });

    // Image → JPEG data URL (pdfmake only reads JPEG/PNG; this also handles GIF/SVG/WebP).
    // Max 1000 px wide (sharp at the 530 pt page width) and cached, so an image used on many pages
    // (banners, icons) is fetched and converted only once.
    const imgCache = new Map();
    function imgData(src) {
      if (!imgCache.has(src)) imgCache.set(src, (async () => {
        const blob = await getBlob(src);
        const u = URL.createObjectURL(blob);
        try {
          const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('not an image')); i.src = u; });
          const w = img.naturalWidth || 600, h = img.naturalHeight || 400, s = Math.min(1, 1000 / w);
          const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
          const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
          return { data: c.toDataURL('image/jpeg', 0.8), w };
        } finally { URL.revokeObjectURL(u); }
      })());
      return imgCache.get(src);
    }

    function pageToHtmlDoc(page) {
      const doc = new DOMParser().parseFromString('<div id="r">' + (page.body || '') + '</div>', 'text/html');
      const root = doc.getElementById('r');
      root.querySelectorAll('script,style,link,noscript').forEach(n => n.remove());
      root.querySelectorAll('iframe,video,audio,object,embed').forEach(n => {
        const src = n.getAttribute('src') || n.getAttribute('data') || (n.querySelector('source') || {}).src || '';
        const abs = src ? new URL(src, ORIGIN).href : '';
        const title = n.getAttribute('title') || 'Embedded media';
        if (abs) embeds.push({ page: page.title, title, url: abs });
        const p = doc.createElement('p');
        p.innerHTML = '<i>[' + esc(title) + ']</i> ' + (abs ? '<a href="' + esc(abs) + '">' + esc(abs) + '</a>' : '');
        n.replaceWith(p);
      });
      root.querySelectorAll('a[href]').forEach(a => { try { a.setAttribute('href', new URL(a.getAttribute('href'), ORIGIN).href); } catch (e) { a.removeAttribute('href'); } });
      return root;
    }

    // All images of a page are loaded at the same time
    async function embedImages(root) {
      await Promise.all(Array.from(root.querySelectorAll('img')).map(async img => {
        const src = img.getAttribute('src');
        try {
          if (!src) throw new Error('no src');
          const d = await imgData(new URL(src, ORIGIN).href);
          img.setAttribute('src', d.data);
          img.setAttribute('width', String(Math.min(Math.round(d.w * 0.75), 530)));
          img.removeAttribute('height'); img.removeAttribute('style');
        } catch (e) {
          const p = root.ownerDocument.createElement('p');
          p.textContent = '[Image: ' + (img.getAttribute('alt') || src || 'unavailable') + ']';
          img.replaceWith(p);
        }
      }));
    }

    function buildPdf(page, root) {
      root.querySelectorAll('table,thead,tbody,tr,td,th').forEach(n => { n.removeAttribute('style'); n.removeAttribute('width'); n.removeAttribute('height'); });
      root.querySelectorAll('colgroup,col').forEach(n => n.remove());
      const content = htmlToPdfmake(root.innerHTML, { tableAutoSize: true });
      const dd = {
        info: { title: page.title },
        pageSize: 'LETTER', pageMargins: [40, 50, 40, 50],
        content: [{ text: page.title, style: 'ttl' }, { text: course.name, style: 'sub' }].concat(content),
        styles: { ttl: { fontSize: 18, bold: true, margin: [0, 0, 0, 2] }, sub: { fontSize: 9, color: '#666666', margin: [0, 0, 0, 12] } },
        defaultStyle: { fontSize: 11, lineHeight: 1.2 },
        footer: (cur, tot) => ({ text: cur + ' / ' + tot, alignment: 'right', fontSize: 8, color: '#888888', margin: [0, 15, 40, 0] })
      };
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('PDF timed out')), 120000);
        try { pdfMake.createPdf(dd).getBlob(b => { clearTimeout(timer); res(b); }); } catch (e) { clearTimeout(timer); rej(e); }
      });
    }

    // PDF building is CPU-heavy, so PDFs are built one at a time while the next pages download
    let pdfChain = Promise.resolve();
    const oneAtATime = fn => { const p = pdfChain.then(() => new Promise(r => setTimeout(r, 0))).then(fn); pdfChain = p.catch(() => {}); return p; };

    const htmlWrap = (title, body) => '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>body{font-family:Arial,sans-serif;max-width:850px;margin:30px auto;padding:0 16px;line-height:1.5}img{max-width:100%}</style></head><body><h1>' + esc(title) + '</h1>' + body + '</body></html>';

    const convertPages = () => pool(pageTasks, PAGE_CONCURRENCY, async t => {
      let page;
      try { page = await api('/courses/' + COURSE_ID + '/pages/' + encodeURIComponent(t.pageUrl)); }
      catch (e) { report.failed.push('Page "' + t.title + '" — ' + e.message); log('✗ ' + t.title, 'e'); tick(); return; }
      if (!isPub(page)) { report.unpublished++; tick(); return; }
      const base = t.prefix + clean(page.title || t.title);
      const root = pageToHtmlDoc(page);
      await embedImages(root);
      if (pdfOK && !cancelled) {
        try {
          const blob = await oneAtATime(() => buildPdf(page, root));
          zip.file(uniquePath(t.folder, base + '.pdf'), blob, { binary: true });
          log('✓ ' + page.title + ' (PDF)'); tick(); return;
        } catch (e) { report.pdfFallback.push(page.title + ' — ' + e.message); log('PDF failed, saved as HTML: ' + page.title, 'w'); }
      }
      zip.file(uniquePath(t.folder, base + '.html'), htmlWrap(page.title, root.innerHTML));
      if (!pdfOK) log('✓ ' + page.title + ' (HTML)');
      tick();
    });

    await Promise.all([downloadFiles(), convertPages()]);
    if (cancelled) return;

    /* ---------- 6. links index + report ---------- */
    let lh = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Module Links — ' + esc(course.name) + '</title><style>body{font-family:Arial,sans-serif;max-width:900px;margin:30px auto;padding:0 16px}h2{border-bottom:2px solid #003865;padding-bottom:4px;margin-top:28px}li{margin:6px 0}.t{color:#666;font-size:12px}</style></head><body><h1>Module Links</h1><p>' + esc(course.name) + ' · exported ' + new Date().toLocaleString() + '</p>';
    let lastMod = null;
    for (const r of linkRows) {
      if (r.module !== lastMod) { if (lastMod !== null) lh += '</ul>'; lh += '<h2>' + esc(r.module) + '</h2><ul>'; lastMod = r.module; }
      lh += '<li><a href="' + esc(r.url || r.canvasUrl) + '">' + esc(r.title) + '</a> <span class="t">— ' + r.type + (r.canvasUrl && r.type !== 'Web link' ? ' · <a href="' + esc(r.canvasUrl) + '">open in Canvas</a>' : '') + '</span></li>';
    }
    if (lastMod !== null) lh += '</ul>';
    if (embeds.length) {
      lh += '<h2>Embedded media in Pages</h2><ul>' + embeds.map(e => '<li><a href="' + esc(e.url) + '">' + esc(e.title) + '</a> <span class="t">— on page “' + esc(e.page) + '”</span></li>').join('') + '</ul>';
    }
    if (!linkRows.length && !embeds.length) lh += '<p>No external links, tools, or embedded media were found.</p>';
    zip.file(ROOT + '/Module Links.html', lh + '</body></html>');

    const rep = [
      'Canvas Course Download Report', '=============================',
      'Course: ' + course.name + ' (' + ORIGIN + '/courses/' + COURSE_ID + ')',
      'Exported: ' + new Date().toLocaleString(),
      'Files: ' + fileTasks.length + ' found · Pages: ' + pageTasks.length + ' · Module links: ' + linkRows.length + ' · Embedded media: ' + embeds.length,
      'Unpublished/hidden items left out: ' + report.unpublished,
      'Modules excluded by rule: ' + (excludedMods.length ? excludedMods.map(x => x.name).join('; ') : 'none'),
      'Size limit: ' + (limitMB === Infinity ? 'none' : limitMB + ' MB'), '',
      'SKIPPED (over size limit): ' + report.skippedLarge.length, ...report.skippedLarge.map(s => '  - ' + s), '',
      'FAILED: ' + report.failed.length, ...report.failed.map(s => '  - ' + s), '',
      'PAGES SAVED AS HTML INSTEAD OF PDF: ' + (pdfOK ? report.pdfFallback.length : 'all (PDF library unavailable)'), ...report.pdfFallback.map(s => '  - ' + s), '',
      'Not included by design: Quizzes, Discussions, Assignments.'
    ].join('\r\n');
    zip.file(ROOT + '/_Download Report.txt', rep);

    /* ---------- 7. build and save the ZIP ---------- */
    status('Building ZIP…');
    const out = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, md => progress(md.percent, 100));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(out);
    a.download = ROOT + '.zip';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);

    progress(1, 1);
    status('Done — ' + mb(out.size) + ' ZIP saved.');
    const problems = report.failed.length + report.skippedLarge.length + report.pdfFallback.length;
    log(problems ? 'Finished with ' + problems + ' item(s) to review — see _Download Report.txt in the ZIP.' : 'Finished with no problems.', problems ? 'w' : '');
  } catch (e) {
    status('Stopped by an error.');
    log(String(e && e.message || e), 'e');
    console.error('[Course Downloader]', e);
  } finally {
    finish();
  }
})();
