/* Shared chapter totals; a reload within 30 minutes does not add another view. */
(() => {
  'use strict';
  // Keep historical counter identities when displayed chapter numbers change.
  const counterKeys = Object.freeze({
    'chapter-1': 'what-is-possible',
    'chapter-2': 'chapter-1',
    'chapter-3': 'chapter-2',
    'chapter-4': 'chapter-3',
    'chapter-5': 'chapter-4',
    'chapter-6': 'chapter-5',
    'chapter-7': 'chapter-6',
    'chapter-8': 'version-control',
    'chapter-9': 'chapter-7',
    'chapter-10': 'openalex-search',
    'chapter-11': 'chapter-8',
    'chapter-12': 'submission-preflight',
    'chapter-13': 'local-llm',
    'chapter-14': 'chapter-9',
    'chapter-15': 'chapter-10',
  });
  const counterKey = slug => counterKeys[slug] || slug;
  const config = window.ARCHIVE_CONFIG || {};
  if (!config.supabaseUrl || !config.supabaseAnonKey || !document.querySelector('[data-chapter-views]')) return;

  const CACHE_KEY = 'first-agent-views-cache';
  const CACHE_TTL_MS = 60 * 1000;
  const readCachedTotals = () => {
    try {
      const stored = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
      if (stored && stored.totals && stored.expires > Date.now()) return stored.totals;
    } catch { /* Storage unavailable. */ }
    return null;
  };
  const writeCachedTotals = totals => {
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({totals, expires:Date.now() + CACHE_TTL_MS})); }
    catch { /* Storage unavailable. */ }
  };

  const call = async (name, payload) => {
    const response = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${name}`, {
      method:'POST', headers:{'Content-Type':'application/json', apikey:config.supabaseAnonKey, Authorization:`Bearer ${config.supabaseAnonKey}`},
      body:JSON.stringify(payload),
    });
    if (!response.ok) throw new Error('Chapter counter unavailable');
    return response.json();
  };
  const display = totals => {
    document.querySelectorAll('[data-chapter-views]').forEach(node => {
      const count = totals?.[counterKey(node.dataset.chapterViews)];
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return;
      node.textContent = `조회 ${count.toLocaleString('ko-KR')}`;
      node.title = '누적 조회수 · 같은 브라우저의 30분 내 재방문은 중복 집계하지 않습니다.';
    });
  };
  const update = async (register = false, explicitSlug = '') => {
    const chapterSlug = explicitSlug || document.querySelector('[data-reading-chapter]')?.dataset.readingChapter;
    const chapter = chapterSlug ? counterKey(chapterSlug) : undefined;
    // Preview visits must not change public totals.
    if (register && chapter && location.hostname === 'archive.jinalee.org') {
      const key = `first-agent-view:${chapter}`;
      let token;
      try {
        const stored = JSON.parse(localStorage.getItem(key) || 'null');
        if (stored && stored.expires > Date.now() && typeof stored.token === 'string') token = stored.token;
        else {
          token = crypto.randomUUID();
          localStorage.setItem(key, JSON.stringify({ token, expires:Date.now() + 30 * 60 * 1000 }));
        }
      } catch {
        token = crypto.randomUUID();
      }
      // Server deduplicates this random token atomically, including reloads.
      try { await call('register_agent_chapter_view', {target_chapter:chapter, visit_token:token}); }
      catch { /* Reading remains available; the totals request can still succeed. */ }
    }
    if (!register) {
      const cached = readCachedTotals();
      if (cached) { display(cached); return; }
    }
    try {
      const totals = await call('get_agent_chapter_views', {});
      writeCachedTotals(totals);
      display(totals);
    } catch {
      document.querySelectorAll('[data-chapter-views]').forEach(node => {
        if (!node.textContent || node.textContent === '조회 —') {
          node.textContent = '조회 —';
          node.title = '조회수를 불러오지 못했습니다.';
        }
      });
    }
  };
  document.addEventListener('agent-content-ready', event => {
    const slug = event instanceof CustomEvent ? event.detail?.chapter || '' : '';
    void update(true, slug);
  });
  const cached = readCachedTotals();
  if (cached) display(cached);
  if (document.visibilityState === 'visible') void update(false);
  else document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void update(false); }, {once:true});
})();
