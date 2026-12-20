/* Load approved chapters via short-lived session or Turnstile with instant SPA navigation and predictive prefetching. */
(() => {
  'use strict';
  const config = window.ARCHIVE_CONFIG || {};
  const SITEKEY = '0x4AAAAAAGeqB-NwX8CCweyr';
  const SESSION_KEY = 'first-agent-reader-session';
  const SESSION_TTL_MS = 59 * 60 * 1000;
  const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  const ENDPOINT = config.supabaseUrl ? `${config.supabaseUrl}/functions/v1/read-agent-chapter-fddf0ae3f883` : '';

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

  let preferJsonFallback = false;
  const postEndpoint = async (payload, timeoutMs = 20000) => {
    const body = JSON.stringify(payload);
    const contentType = preferJsonFallback ? 'application/json' : 'text/plain;charset=UTF-8';
    let response = await fetch(ENDPOINT, {
      method:'POST',
      headers:{'Content-Type': contentType},
      body,
      cache:'no-store',
      signal:AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 415 && !preferJsonFallback) {
      preferJsonFallback = true;
      response = await fetch(ENDPOINT, {
        method:'POST',
        headers:{'Content-Type': 'application/json'},
        body,
        cache:'no-store',
        signal:AbortSignal.timeout(timeoutMs),
      });
    }
    return response;
  };

  const turnstileWaiters = [];
  let turnstileWatching = false;
  const flushTurnstile = ok => {
    turnstileWatching = false;
    while (turnstileWaiters.length) {
      const waiter = turnstileWaiters.shift();
      if (ok) waiter.onReady();
      else if (waiter.onError) waiter.onError();
    }
  };
  const ensureTurnstile = (onReady, onError) => {
    if (window.turnstile) { onReady(); return; }
    turnstileWaiters.push({onReady, onError});
    if (turnstileWatching) return;
    turnstileWatching = true;
    let script = document.querySelector(`script[src^="${TURNSTILE_SRC}"]`);
    if (!script) {
      script = document.createElement('script');
      script.src = TURNSTILE_SRC;
      script.async = true;
      document.head.append(script);
    }
    const onLoad = () => { if (window.turnstile) flushTurnstile(true); else poll(); };
    const onErr = () => flushTurnstile(false);
    script.addEventListener('load', onLoad, {once:true});
    script.addEventListener('error', onErr, {once:true});
    let attempts = 0;
    const poll = () => {
      if (!turnstileWatching) return;
      if (window.turnstile) { flushTurnstile(true); return; }
      attempts += 1;
      if (attempts < 120) setTimeout(poll, 50);
      else flushTurnstile(false);
    };
    setTimeout(poll, 50);
  };

  // Mode A: Landing page silent Turnstile & Edge Function warmup.
  const warmupEl = document.querySelector('[data-agent-warmup]');
  const article = document.querySelector('[data-reading-chapter]');
  if (!article) {
    if (!warmupEl || !ENDPOINT || readSession()) return;
    ensureTurnstile(() => {
      try {
        window.turnstile.render(warmupEl, {
          sitekey:SITEKEY,
          action:'read_book_session',
          theme:'light',
          language:'ko',
          appearance:'interaction-only',
          callback:async token => {
            try {
              const response = await postEndpoint({mode:'session', token}, 15000);
              if (!response.ok) return;
              const result = await response.json();
              if (typeof result.sessionToken === 'string') writeSession(result.sessionToken);
            } catch { /* Silent warmup failure; chapter page handles verification. */ }
          },
        });
      } catch { /* Silent warmup failure. */ }
    });
    return;
  }

  // Mode B: Protected chapter reader with in-memory cache, predictive prefetch, and SPA transitions.
  const content = document.querySelector('[data-agent-content]');
  const gate = document.querySelector('[data-agent-verification]');
  const status = document.querySelector('[data-agent-load-status]');
  const retry = document.querySelector('[data-agent-retry]');
  if (!content || !gate || !status || !retry) return;

  const chaptersList = (() => {
    try {
      const node = document.querySelector('script[data-agent-chapters]');
      const parsed = JSON.parse(node?.textContent || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  })();
  const chapterBySlug = new Map(chaptersList.map(item => [item.slug, item]));
  const indexBySlug = new Map(chaptersList.map((item, idx) => [item.slug, idx]));

  // Private closure caches: chapter bodies stay only in JS RAM, never in storage or on window.
  const chapterCache = new Map();
  const inFlight = new Map();
  let activePrefetches = 0;
  let currentChapter = article.dataset.readingChapter || '';
  let activeNavSeq = 0;
  let widget;
  let loading = false;

  const siteRoot = document.documentElement.dataset.siteRoot || '../../../';
  const bookBaseUrl = new URL(`${siteRoot}book/first-ai-agent/`, location.href);
  const extractChapterSlug = anchor => {
    if (!anchor || anchor.origin !== location.origin) return '';
    if (!anchor.pathname.startsWith(bookBaseUrl.pathname)) return '';
    const rest = anchor.pathname.slice(bookBaseUrl.pathname.length).replace(/\/+$/, '');
    if (!rest || rest.includes('/')) return '';
    return chapterBySlug.has(rest) ? rest : '';
  };

  const fail = (message, seq = activeNavSeq) => {
    if (seq !== activeNavSeq) return;
    gate.hidden = false;
    status.textContent = message;
    retry.hidden = false;
    content.setAttribute('aria-busy', 'false');
  };

  const prefetchChapter = slug => {
    if (!slug || !ENDPOINT || !chapterBySlug.has(slug)) return;
    if (chapterCache.has(slug) || inFlight.has(slug) || activePrefetches >= 2) return;
    if (navigator.connection?.saveData) return;
    const sessionToken = readSession();
    if (!sessionToken) return;
    activePrefetches += 1;
    const promise = (async () => {
      try {
        const response = await postEndpoint({chapter:slug, sessionToken}, 15000);
        if (response.status === 403) { clearSession(); return null; }
        if (!response.ok) return null;
        const result = await response.json();
        if (result.chapter !== slug || typeof result.html !== 'string') return null;
        chapterCache.set(slug, result.html);
        return result.html;
      } catch {
        return null;
      } finally {
        activePrefetches = Math.max(0, activePrefetches - 1);
        inFlight.delete(slug);
      }
    })();
    inFlight.set(slug, promise);
  };

  const scheduleNextPrefetch = slug => {
    const idx = indexBySlug.get(slug);
    if (idx === undefined) return;
    const next = chaptersList[idx + 1];
    if (!next || chapterCache.has(next.slug)) return;
    const run = () => prefetchChapter(next.slug);
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, {timeout:1200});
    else setTimeout(run, 200);
  };

  const renderChapter = (slug, html, hash = '', isSoftNav = false) => {
    // The response contains only our authored HTML from the trusted chapter endpoint.
    content.innerHTML = html;
    const sectionNav = document.querySelector('[data-agent-sections]');
    if (sectionNav) {
      const links = [];
      content.querySelectorAll('h2').forEach((heading, index) => {
        if (!heading.id) heading.id = `section-${index}`;
        const link = document.createElement('a');
        link.href = `#${heading.id}`;
        link.textContent = heading.textContent;
        links.push(link);
      });
      sectionNav.replaceChildren(...links);
    }
    content.querySelectorAll('table').forEach(table => {
      const wrap = document.createElement('div');
      wrap.className = 'agent-table';
      table.before(wrap);
      wrap.append(table);
    });
    content.querySelectorAll('img').forEach(image => {
      image.draggable = false;
      image.decoding = 'async';
      if (!image.loading) image.loading = 'lazy';
    });
    gate.hidden = true;
    retry.hidden = true;
    content.setAttribute('aria-busy', 'false');
    document.dispatchEvent(new CustomEvent('agent-content-ready', {detail:{chapter:slug}}));
    if (hash) {
      try { document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView(); }
      catch { /* Invalid hash is harmless. */ }
    } else if (isSoftNav) {
      window.scrollTo({top:0, behavior:'instant'});
    }
    scheduleNextPrefetch(slug);
  };

  const updateChromeForChapter = slug => {
    const meta = chapterBySlug.get(slug);
    if (!meta) return;
    const idx = indexBySlug.get(slug);
    article.dataset.readingChapter = slug;
    document.title = `${meta.title} · 연구자의 첫 AI 에이전트 | 모르는 채로 나아가기`;
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) canonical.href = `https://archive.jinalee.org/book/first-ai-agent/${slug}/`;

    const breadcrumb = article.querySelector('.post-header .breadcrumb');
    if (breadcrumb) {
      const homeLink = breadcrumb.querySelector('a');
      if (homeLink) breadcrumb.replaceChildren(homeLink, document.createTextNode(` · ${meta.part}`));
    }
    const h1 = article.querySelector('.post-header h1');
    if (h1) h1.textContent = meta.title;

    const headerViews = article.querySelector('.post-header .chapter-views');
    if (headerViews) {
      headerViews.dataset.chapterViews = slug;
      const sidebarCounter = document.querySelector(`.docs-sidebar [data-chapter-views="${CSS.escape(slug)}"]`);
      headerViews.textContent = sidebarCounter?.textContent || '조회 —';
    }

    const prev = idx > 0 ? chaptersList[idx - 1] : null;
    const next = idx + 1 < chaptersList.length ? chaptersList[idx + 1] : null;
    const postNav = article.querySelector('.post-nav');
    if (postNav) {
      const [prevLink, nextLink] = postNav.querySelectorAll('a');
      if (prevLink) {
        prevLink.href = `${siteRoot}book/first-ai-agent/${prev ? `${prev.slug}/` : ''}`;
        const label = prevLink.querySelector('.nav-label');
        const title = prevLink.querySelector('.nav-title');
        if (label) label.textContent = prev ? '이전 장' : '돌아가기';
        if (title) title.textContent = prev ? prev.title : '책 소개';
      }
      if (nextLink) {
        nextLink.href = `${siteRoot}book/first-ai-agent/${next ? `${next.slug}/` : ''}`;
        const label = nextLink.querySelector('.nav-label');
        const title = nextLink.querySelector('.nav-title');
        if (label) label.textContent = next ? '다음 장' : '차례';
        if (title) title.textContent = next ? next.title : '공개된 차례 보기';
      }
    }

    document.querySelectorAll('.docs-sidebar .agent-chapters a').forEach(link => {
      const linkSlug = extractChapterSlug(link);
      const isCurrent = linkSlug === slug;
      link.classList.toggle('active', isCurrent);
      if (isCurrent) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  };

  const renderWidget = (slug, seq) => {
    if (seq !== activeNavSeq) return;
    gate.hidden = false;
    status.textContent = '본문을 열기 위해 브라우저를 확인하고 있습니다.';
    retry.hidden = true;
    content.setAttribute('aria-busy', 'true');
    if (widget !== undefined && window.turnstile) {
      try { window.turnstile.remove(widget); } catch { /* Already removed. */ }
      widget = undefined;
    }
    widget = window.turnstile.render('[data-agent-challenge]', {
      sitekey:SITEKEY,
      action:`read_${slug.replaceAll('-', '_')}`,
      theme:'light',
      language:'ko',
      appearance:'interaction-only',
      callback:token => { void loadChapter(slug, {token}, seq, '', false); },
      'error-callback':() => { fail('브라우저 확인을 마치지 못했습니다. 다시 시도해 주세요.', seq); },
      'expired-callback':() => { if (!loading) fail('확인 시간이 지났습니다. 다시 확인해 주세요.', seq); },
      'timeout-callback':() => { fail('확인 시간이 지났습니다. 다시 확인해 주세요.', seq); },
    });
  };

  const startTurnstile = (slug, seq) => {
    if (seq !== activeNavSeq) return;
    gate.hidden = false;
    status.textContent = '본문을 열기 위해 브라우저를 확인하고 있습니다.';
    retry.hidden = true;
    content.setAttribute('aria-busy', 'true');
    ensureTurnstile(
      () => renderWidget(slug, seq),
      () => fail('브라우저 확인을 불러오지 못했습니다. 연결 상태를 확인해 주세요.', seq),
    );
  };

  const loadChapter = async (slug, payload, seq, hash = '', isSoftNav = false, bootstrapPromise = null) => {
    if (seq !== activeNavSeq) return;
    if (chapterCache.has(slug)) {
      renderChapter(slug, chapterCache.get(slug), hash, isSoftNav);
      return;
    }
    loading = true;
    gate.hidden = false;
    retry.hidden = true;
    status.textContent = '본문을 불러오고 있습니다.';
    content.setAttribute('aria-busy', 'true');
    const usingSession = Boolean(payload.sessionToken);
    let fallbackToTurnstile = false;
    try {
      if (usingSession && inFlight.has(slug)) {
        const prefetched = await inFlight.get(slug);
        if (seq !== activeNavSeq) return;
        if (typeof prefetched === 'string') {
          renderChapter(slug, prefetched, hash, isSoftNav);
          return;
        }
      }
      let response;
      if (bootstrapPromise) {
        response = await bootstrapPromise;
        if (response.status === 415) {
          preferJsonFallback = true;
          response = await postEndpoint({chapter:slug, ...payload});
        }
      } else {
        response = await postEndpoint({chapter:slug, ...payload});
      }
      if (seq !== activeNavSeq) return;
      if (response.status === 403 && usingSession) {
        clearSession();
        fallbackToTurnstile = true;
        return;
      }
      if (!response.ok) throw new Error('Chapter unavailable');
      const result = await response.json();
      if (seq !== activeNavSeq) return;
      if (result.chapter !== slug || typeof result.html !== 'string') throw new Error('Invalid chapter');
      if (typeof result.sessionToken === 'string') writeSession(result.sessionToken);
      chapterCache.set(slug, result.html);
      renderChapter(slug, result.html, hash, isSoftNav);
    } catch {
      fail('본문을 불러오지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.', seq);
    } finally {
      loading = false;
      if (fallbackToTurnstile && seq === activeNavSeq) startTurnstile(slug, seq);
    }
  };

  const navigateToChapter = (slug, url, pushHistory) => {
    if (!chapterBySlug.has(slug)) { location.href = url.href; return; }
    if (slug === currentChapter) {
      if (url.hash) {
        try { document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView(); }
        catch { /* Invalid hash. */ }
      } else {
        window.scrollTo({top:0, behavior:'smooth'});
      }
      return;
    }
    activeNavSeq += 1;
    const seq = activeNavSeq;
    currentChapter = slug;
    if (pushHistory) history.pushState({chapter:slug}, '', `${url.pathname}${url.hash}`);
    updateChromeForChapter(slug);
    if (chapterCache.has(slug)) {
      renderChapter(slug, chapterCache.get(slug), url.hash, true);
      return;
    }
    content.replaceChildren();
    const sessionToken = readSession();
    if (sessionToken) void loadChapter(slug, {sessionToken}, seq, url.hash, true);
    else startTurnstile(slug, seq);
  };

  // SPA click interception for internal chapter links.
  if (chaptersList.length) {
    try { history.replaceState({chapter:currentChapter}, '', location.href); } catch { /* Harmless. */ }
    document.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
      const slug = extractChapterSlug(anchor);
      if (!slug) return;
      event.preventDefault();
      navigateToChapter(slug, new URL(anchor.href, location.href), true);
    });
    window.addEventListener('popstate', () => {
      const rest = location.pathname.startsWith(bookBaseUrl.pathname)
        ? location.pathname.slice(bookBaseUrl.pathname.length).replace(/\/+$/, '')
        : '';
      if (rest && chapterBySlug.has(rest)) {
        navigateToChapter(rest, new URL(location.href), false);
      } else {
        location.reload();
      }
    });

    // Predictive prefetch on hover (debounced) and pointerdown/focus (immediate).
    let hoverTimer;
    document.addEventListener('pointerover', event => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      const slug = extractChapterSlug(anchor);
      if (!slug || slug === currentChapter) return;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => prefetchChapter(slug), 60);
    }, {passive:true});
    document.addEventListener('pointerdown', event => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      const slug = extractChapterSlug(anchor);
      if (slug && slug !== currentChapter) prefetchChapter(slug);
    }, {passive:true});
    document.addEventListener('focusin', event => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      const slug = extractChapterSlug(anchor);
      if (slug && slug !== currentChapter) prefetchChapter(slug);
    }, {passive:true});
  }

  retry.addEventListener('click', () => {
    if (loading) return;
    if (!ENDPOINT) { location.reload(); return; }
    const seq = activeNavSeq;
    const sessionToken = readSession();
    if (sessionToken) { void loadChapter(currentChapter, {sessionToken}, seq, location.hash, false); return; }
    startTurnstile(currentChapter, seq);
  });

  if (!ENDPOINT) { fail('현재 본문을 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'); return; }
  const boot = window.__agentBootstrap;
  if (boot) { try { delete window.__agentBootstrap; } catch { window.__agentBootstrap = undefined; } }
  const sessionToken = readSession();
  if (sessionToken) {
    const bootPromise = boot && boot.chapter === currentChapter ? boot.promise : null;
    void loadChapter(currentChapter, {sessionToken}, activeNavSeq, location.hash, false, bootPromise);
  } else {
    startTurnstile(currentChapter, activeNavSeq);
  }
})();
