/* Load one approved chapter after server-side Turnstile verification. */
(() => {
  'use strict';
  const chapter = document.querySelector('[data-reading-chapter]')?.dataset.readingChapter;
  const content = document.querySelector('[data-agent-content]');
  const gate = document.querySelector('[data-agent-verification]');
  const status = document.querySelector('[data-agent-load-status]');
  const retry = document.querySelector('[data-agent-retry]');
  const config = window.ARCHIVE_CONFIG || {};
  if (!chapter || !content || !gate || !status || !retry) return;
  let widget;
  let loading = false;
  let complete = false;
  const fail = message => {
    if (complete) return;
    status.textContent = message;
    retry.hidden = false;
    content.setAttribute('aria-busy', 'false');
  };
  const load = async token => {
    if (loading || complete) return;
    loading = true;
    retry.hidden = true;
    status.textContent = '본문을 불러오고 있습니다.';
    content.setAttribute('aria-busy', 'true');
    try {
      const response = await fetch(`${config.supabaseUrl}/functions/v1/read-agent-chapter-4986d6931de4`, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({chapter, token}), cache:'no-store', signal:AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error('Chapter unavailable');
      const result = await response.json();
      if (result.chapter !== chapter || typeof result.html !== 'string') throw new Error('Invalid chapter');
      // The response contains only our authored HTML from the trusted chapter endpoint.
      content.innerHTML = result.html;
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
    } catch {
      fail('본문을 불러오지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.');
    } finally { loading = false; }
  };
  const start = () => {
    status.textContent = '본문을 열기 위해 브라우저를 확인하고 있습니다.';
    retry.hidden = true;
    content.setAttribute('aria-busy', 'true');
    widget = window.turnstile.render('[data-agent-challenge]', {
      sitekey:'0x4AAAAAAGeqB-NwX8CCweyr', action:`read_${chapter.replaceAll('-', '_')}`,
      theme:'light', language:'ko', appearance:'interaction-only',
      callback:load,
      'error-callback':() => { fail('브라우저 확인을 마치지 못했습니다. 다시 시도해 주세요.'); },
      'expired-callback':() => { if (!loading) fail('확인 시간이 지났습니다. 다시 확인해 주세요.'); },
      'timeout-callback':() => { fail('확인 시간이 지났습니다. 다시 확인해 주세요.'); },
    });
  };
  retry.addEventListener('click', () => {
    if (loading) return;
    if (!window.turnstile || !config.supabaseUrl) { location.reload(); return; }
    if (widget !== undefined) window.turnstile.remove(widget);
    start();
  });
  if (!config.supabaseUrl) { fail('현재 본문을 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'); return; }
  const script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  script.async = true;
  script.onload = start;
  script.onerror = () => fail('브라우저 확인을 불러오지 못했습니다. 연결 상태를 확인해 주세요.');
  document.head.append(script);
})();
