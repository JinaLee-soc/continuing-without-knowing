/* Load one approved chapter using a short-lived reading session or Turnstile verification. */
(() => {
  'use strict';
  const chapter = document.querySelector('[data-reading-chapter]')?.dataset.readingChapter;
  const content = document.querySelector('[data-agent-content]');
  const gate = document.querySelector('[data-agent-verification]');
  const status = document.querySelector('[data-agent-load-status]');
  const retry = document.querySelector('[data-agent-retry]');
  const config = window.ARCHIVE_CONFIG || {};
  if (!chapter || !content || !gate || !status || !retry) return;
  const SESSION_KEY = 'first-agent-reader-session';
  const SESSION_TTL_MS = 59 * 60 * 1000;
  let widget;
  let loading = false;
  let complete = false;
  let turnstileLoading = false;
  const readSession = () => {
    try {
      const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      if (stored && typeof stored.token === 'string' && stored.expires > Date.now()) return stored.token;
      sessionStorage.removeItem(SESSION_KEY);
    } catch { /* Storage unavailable. */ }
    return '';
  };
  const writeSession = token => {
    if (typeof token !== 'string' || !token) return;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({token, expires:Date.now() + SESSION_TTL_MS})); }
    catch { /* Storage unavailable. */ }
  };
  const clearSession = () => {
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* Storage unavailable. */ }
  };
  const fail = message => {
    if (complete) return;
    status.textContent = message;
    retry.hidden = false;
    content.setAttribute('aria-busy', 'false');
  };
  const renderChapter = html => {
    // The response contains only our authored HTML from the trusted chapter endpoint.
    content.innerHTML = html;
    const sectionNav = document.querySelector('[data-agent-sections]');
    content.querySelectorAll('h2').forEach((heading, index) => {
      if (!sectionNav) return;
      if (!heading.id) heading.id = `section-${index}`;
      const link = document.createElement('a');
      link.href = `#${heading.id}`;
      link.textContent = heading.textContent;
      sectionNav.append(link);
    });
    content.querySelectorAll('table').forEach(table => {
      const wrap = document.createElement('div');
      wrap.className = 'agent-table';
      table.before(wrap);
      wrap.append(table);
    });
    content.querySelectorAll('img').forEach(image => { image.draggable = false; });
    complete = true;
    gate.hidden = true;
    content.setAttribute('aria-busy', 'false');
    document.dispatchEvent(new Event('agent-content-ready'));
    if (location.hash) {
      try { document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView(); } catch { /* Invalid hash is harmless. */ }
    }
  };
  const load = async payload => {
    if (loading || complete) return;
    loading = true;
    retry.hidden = true;
    status.textContent = '본문을 불러오고 있습니다.';
    content.setAttribute('aria-busy', 'true');
    const usingSession = Boolean(payload.sessionToken);
    let fallbackToTurnstile = false;
    try {
      const response = await fetch(`${config.supabaseUrl}/functions/v1/read-agent-chapter-fddf0ae3f883`, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({chapter, ...payload}), cache:'no-store', signal:AbortSignal.timeout(20000),
      });
      if (response.status === 403 && usingSession) {
        clearSession();
        fallbackToTurnstile = true;
        return;
      }
      if (!response.ok) throw new Error('Chapter unavailable');
      const result = await response.json();
      if (result.chapter !== chapter || typeof result.html !== 'string') throw new Error('Invalid chapter');
      if (typeof result.sessionToken === 'string') writeSession(result.sessionToken);
      renderChapter(result.html);
    } catch {
      fail('본문을 불러오지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.');
    } finally {
      loading = false;
      if (fallbackToTurnstile) startTurnstile();
    }
  };
  const renderWidget = () => {
    status.textContent = '본문을 열기 위해 브라우저를 확인하고 있습니다.';
    retry.hidden = true;
    content.setAttribute('aria-busy', 'true');
    widget = window.turnstile.render('[data-agent-challenge]', {
      sitekey:'0x4AAAAAAGeqB-NwX8CCweyr', action:`read_${chapter.replaceAll('-', '_')}`,
      theme:'light', language:'ko', appearance:'interaction-only',
      callback:token => load({token}),
      'error-callback':() => { fail('브라우저 확인을 마치지 못했습니다. 다시 시도해 주세요.'); },
      'expired-callback':() => { if (!loading) fail('확인 시간이 지났습니다. 다시 확인해 주세요.'); },
      'timeout-callback':() => { fail('확인 시간이 지났습니다. 다시 확인해 주세요.'); },
    });
  };
  const startTurnstile = () => {
    if (complete || loading) return;
    if (window.turnstile) { renderWidget(); return; }
    if (turnstileLoading) return;
    turnstileLoading = true;
    status.textContent = '본문을 열기 위해 브라우저를 확인하고 있습니다.';
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => { turnstileLoading = false; renderWidget(); };
    script.onerror = () => { turnstileLoading = false; fail('브라우저 확인을 불러오지 못했습니다. 연결 상태를 확인해 주세요.'); };
    document.head.append(script);
  };
  retry.addEventListener('click', () => {
    if (loading) return;
    if (!config.supabaseUrl) { location.reload(); return; }
    const sessionToken = readSession();
    if (sessionToken) { void load({sessionToken}); return; }
    if (!window.turnstile) { startTurnstile(); return; }
    if (widget !== undefined) window.turnstile.remove(widget);
    renderWidget();
  });
  if (!config.supabaseUrl) { fail('현재 본문을 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'); return; }
  const sessionToken = readSession();
  if (sessionToken) void load({sessionToken});
  else startTurnstile();
})();
