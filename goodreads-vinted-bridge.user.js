// ==UserScript==
// @name         Goodreads -> Vinted Bridge
// @namespace    https://tampermonkey.net/
// @version      1.0.0
// @description  Enrich Goodreads book pages with Vinted results, Google Books metadata, and quick external links.
// @author       Perplexity
// @match        https://www.goodreads.com/book/show/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      www.vinted.fr
// @connect      www.googleapis.com
// @connect      api.babelio.com
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const STORE_KEY = 'gr-vinted-bridge-config-v1';
  const DEFAULTS = {
    vintedBase: 'https://www.vinted.fr',
    maxResults: 6,
    requestDelayMs: 1400,
    useGoogleBooks: true,
    preferIsbnSearch: true,
    useBabelioLink: true,
    autoFetchVinted: true,
    strictAuthorMatch: false,
    debug: false,
  };

  const CONFIG = loadConfig();
  const state = {
    root: null,
    book: null,
    lastFetchAt: 0,
  };

  const STYLE = `
    #tm-gr-vinted-root {
      margin-top: 16px; border: 1px solid #d9d9d9; border-radius: 12px; background: #fff; color: #242424;
      box-shadow: 0 4px 18px rgba(0,0,0,.06); overflow: hidden;
    }
    #tm-gr-vinted-root * { box-sizing: border-box; }
    .tm-gr-head {
      display:flex; justify-content:space-between; gap:12px; align-items:center; padding:12px 14px; border-bottom:1px solid #ececec;
      background: linear-gradient(180deg, #fafafa, #fff);
    }
    .tm-gr-head h3 { margin:0; font: 700 16px/1.2 system-ui, sans-serif; }
    .tm-gr-muted { color:#666; font: 12px/1.4 system-ui, sans-serif; }
    .tm-gr-actions { display:flex; gap:8px; flex-wrap:wrap; }
    .tm-gr-btn {
      appearance:none; border:1px solid #d0d0d0; background:#fff; color:#222; border-radius:8px; padding:8px 10px;
      font: 600 12px/1 system-ui, sans-serif; cursor:pointer; text-decoration:none;
    }
    .tm-gr-btn:hover { background:#f7f7f7; }
    .tm-gr-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(220px,1fr)); gap:12px; padding:14px; }
    .tm-gr-card {
      border:1px solid #ececec; border-radius:12px; overflow:hidden; background:#fff; display:flex; flex-direction:column; min-height:100%;
    }
    .tm-gr-card img { width:100%; aspect-ratio:1/1; object-fit:cover; background:#f2f2f2; }
    .tm-gr-card-body { padding:10px; display:grid; gap:6px; }
    .tm-gr-price { font: 700 17px/1.1 system-ui, sans-serif; }
    .tm-gr-title { font: 600 13px/1.35 system-ui, sans-serif; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
    .tm-gr-meta { font: 12px/1.35 system-ui, sans-serif; color:#555; display:grid; gap:2px; }
    .tm-gr-score { display:inline-flex; width:max-content; align-items:center; border-radius:999px; background:#eef7ee; color:#206a2f; padding:3px 8px; font: 700 11px/1 system-ui, sans-serif; }
    .tm-gr-low { background:#fff3e8; color:#9a4f00; }
    .tm-gr-empty, .tm-gr-loading { padding:14px; font: 13px/1.5 system-ui, sans-serif; }
    .tm-gr-tools { padding:0 14px 14px; display:grid; gap:10px; }
    .tm-gr-box { border:1px solid #ececec; border-radius:10px; padding:10px; background:#fcfcfc; }
    .tm-gr-links { display:flex; gap:8px; flex-wrap:wrap; }
    .tm-gr-inline { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    .tm-gr-config { display:grid; gap:8px; grid-template-columns: repeat(auto-fill,minmax(180px,1fr)); }
    .tm-gr-config label { display:grid; gap:4px; font: 12px/1.3 system-ui, sans-serif; color:#555; }
    .tm-gr-config input[type="text"], .tm-gr-config input[type="number"] {
      border:1px solid #d0d0d0; border-radius:8px; padding:8px; background:#fff;
    }
    .tm-gr-kv { display:grid; gap:4px; font: 12px/1.45 system-ui, sans-serif; }
    @media (max-width: 800px) { .tm-gr-head { align-items:flex-start; flex-direction:column; } }
  `;

  function loadConfig() {
    try {
      const raw = typeof GM_getValue === 'function' ? GM_getValue(STORE_KEY, null) : null;
      return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
    } catch {
      return { ...DEFAULTS };
    }
  }

  function saveConfig() {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(STORE_KEY, JSON.stringify(CONFIG));
    } catch {}
  }

  function log(...args) {
    if (CONFIG.debug) console.log('[GR->Vinted]', ...args);
  }

  function normalize(s) {
    return (s || '')
      .toString()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function qs(sel, root = document) { return root.querySelector(sel); }
  function qsa(sel, root = document) { return [...root.querySelectorAll(sel)]; }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  function request(url, responseType = 'text') {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        responseType,
        headers: { 'Accept': responseType === 'json' ? 'application/json' : 'text/html,application/xhtml+xml' },
        onload: (res) => resolve(res),
        onerror: reject,
        ontimeout: reject,
      });
    });
  }

  function getBookData() {
    const title = qs('h1[data-testid="bookTitle"]')?.textContent?.trim() || qs('h1.Text__title1')?.textContent?.trim() || document.title.split(' by ')[0].trim();
    const authorEls = qsa('.ContributorLink__name');
    const authors = authorEls.map(el => el.textContent.trim()).filter(Boolean);

    const nextDataText = qs('#__NEXT_DATA__')?.textContent;
    let json = null;
    try { if (nextDataText) json = JSON.parse(nextDataText); } catch {}

    let isbn13 = '';
    let isbn10 = '';
    let publisher = '';
    let pubDate = '';
    let pages = '';
    let cover = '';
    let description = '';

    const raw = JSON.stringify(json || {});
    const m13 = raw.match(/"isbn13"\s*:?\s*"?(97[0-9]{10})"?/i);
    const m10 = raw.match(/"isbn"\s*:?\s*"?([0-9xX]{10})"?/i);
    if (m13) isbn13 = m13[1];
    if (m10) isbn10 = m10[1];

    try {
      const bookPage = json?.props?.pageProps?.apolloState;
      if (bookPage) {
        const objects = Object.values(bookPage).filter(Boolean);
        const bookObj = objects.find(o => o?.title && (o?.primaryContributorEdge || o?.bookDetails));
        if (bookObj) {
          publisher = bookObj?.details?.publisher || bookObj?.publisher || publisher;
          pubDate = bookObj?.details?.publicationTime || bookObj?.publicationTime || pubDate;
          pages = String(bookObj?.details?.numPages || bookObj?.numPages || '');
          description = bookObj?.description || description;
          cover = bookObj?.imageUrl || bookObj?.image?.url || cover;
        }
      }
    } catch {}

    if (!cover) cover = qs('img.ResponsiveImage')?.src || qs('img[alt*="cover"]')?.src || '';
    if (!description) description = qs('[data-testid="description"] span.Formatted')?.textContent?.trim() || '';

    return {
      title,
      authors,
      author: authors[0] || '',
      isbn13,
      isbn10,
      publisher,
      pubDate,
      pages,
      cover,
      description,
      url: location.href,
    };
  }

  function buildVintedSearchUrls(book) {
    const qTitleAuthor = encodeURIComponent(`${book.title} ${book.author}`.trim());
    const qTitle = encodeURIComponent(book.title);
    const qIsbn = encodeURIComponent(book.isbn13 || book.isbn10 || '');
    return {
      main: `${CONFIG.vintedBase}/catalog?search_text=${CONFIG.preferIsbnSearch && qIsbn ? qIsbn : qTitleAuthor}`,
      fallbackTitleAuthor: `${CONFIG.vintedBase}/catalog?search_text=${qTitleAuthor}`,
      fallbackTitle: `${CONFIG.vintedBase}/catalog?search_text=${qTitle}`,
      isbn: qIsbn ? `${CONFIG.vintedBase}/catalog?search_text=${qIsbn}` : '',
    };
  }

  function buildExternalLinks(book) {
    const q = encodeURIComponent(`${book.title} ${book.author}`.trim());
    const isbn = encodeURIComponent(book.isbn13 || book.isbn10 || '');
    return {
      googleBooks: `https://www.google.com/search?tbm=bks&q=${isbn || q}`,
      babelio: `https://www.google.com/search?q=site%3Ababelio.com+${q}`,
      vinted: buildVintedSearchUrls(book).main,
    };
  }

  function scoreResult(book, item) {
    const nt = normalize(book.title);
    const na = normalize(book.author);
    const it = normalize(item.title);
    const ia = normalize(item.rawText || '');
    let score = 0;
    if (it.includes(nt) || nt.includes(it)) score += 60;
    const titleWords = nt.split(' ').filter(w => w.length > 3);
    score += titleWords.filter(w => it.includes(w)).length * 8;
    if (na && ia.includes(na)) score += 30;
    if (book.isbn13 && ia.includes(normalize(book.isbn13))) score += 100;
    if (book.isbn10 && ia.includes(normalize(book.isbn10))) score += 100;
    return score;
  }

  function parseVintedSearchHtml(html, book) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const anchors = qsa('a[href*="/items/"]', doc);
    const seen = new Set();
    const items = [];

    for (const a of anchors) {
      const href = a.href || a.getAttribute('href') || '';
      if (!href || seen.has(href)) continue;
      seen.add(href);
      const card = a.closest('article, div, li') || a;
      const rawText = (card.innerText || a.innerText || '').trim();
      const img = card.querySelector('img');
      const title = (img?.alt || rawText.split('\n')[0] || '').trim();
      const priceMatch = rawText.match(/(\d+[\.,]\d{2})\s*€/);
      const totalMatch = rawText.match(/(\d+[\.,]\d{2})\s*€\s*(incl|inclut|incl\.)/i);
      const score = scoreResult(book, { title, rawText });
      items.push({
        href,
        title,
        price: priceMatch ? priceMatch[1].replace(',', '.') : '',
        total: totalMatch ? totalMatch[1].replace(',', '.') : '',
        image: img?.src || '',
        rawText,
        score,
      });
    }

    items.sort((a, b) => b.score - a.score || Number(a.price || 9999) - Number(b.price || 9999));
    const filtered = CONFIG.strictAuthorMatch && book.author
      ? items.filter(i => normalize(i.rawText).includes(normalize(book.author)))
      : items;
    return filtered.slice(0, CONFIG.maxResults);
  }

  async function fetchGoogleBooks(book) {
    const q = book.isbn13 || book.isbn10
      ? `isbn:${encodeURIComponent(book.isbn13 || book.isbn10)}`
      : encodeURIComponent(`intitle:${book.title} inauthor:${book.author}`);
    const url = `https://www.googleapis.com/books/v1/volumes?q=${q}&maxResults=1&printType=books`;
    const res = await request(url);
    const data = JSON.parse(res.responseText || '{}');
    const item = data.items?.[0]?.volumeInfo;
    if (!item) return null;
    return {
      title: item.title || '',
      authors: item.authors || [],
      publisher: item.publisher || '',
      publishedDate: item.publishedDate || '',
      pageCount: item.pageCount || '',
      categories: item.categories || [],
      image: item.imageLinks?.thumbnail || item.imageLinks?.smallThumbnail || '',
      description: item.description || '',
      infoLink: data.items?.[0]?.volumeInfo?.infoLink || data.items?.[0]?.selfLink || '',
    };
  }

  function mount() {
    const host = qs('[data-testid="BookPage"] main') || qs('main') || document.body;
    const root = document.createElement('section');
    root.id = 'tm-gr-vinted-root';
    root.innerHTML = `
      <style>${STYLE}</style>
      <div class="tm-gr-head">
        <div>
          <h3>Vinted / metadata bridge</h3>
          <div class="tm-gr-muted" data-role="subtitle"></div>
        </div>
        <div class="tm-gr-actions">
          <button class="tm-gr-btn" data-role="fetch">Refresh Vinted</button>
          <a class="tm-gr-btn" data-role="open-vinted" target="_blank" rel="noopener noreferrer">Open Vinted</a>
          <button class="tm-gr-btn" data-role="toggle-config">Config</button>
        </div>
      </div>
      <div class="tm-gr-loading" data-role="status">Initialisation…</div>
      <div class="tm-gr-grid" data-role="results" hidden></div>
      <div class="tm-gr-tools">
        <div class="tm-gr-box">
          <div class="tm-gr-inline" style="justify-content:space-between; margin-bottom:8px;">
            <strong style="font:700 13px system-ui,sans-serif;">Book metadata</strong>
            <div class="tm-gr-links">
              <a class="tm-gr-btn" data-role="google-books" target="_blank" rel="noopener noreferrer">Google Books</a>
              <a class="tm-gr-btn" data-role="babelio" target="_blank" rel="noopener noreferrer">Babelio</a>
            </div>
          </div>
          <div class="tm-gr-kv" data-role="meta"></div>
        </div>
        <div class="tm-gr-box" data-role="config-box" hidden>
          <div class="tm-gr-config">
            <label>Vinted base URL<input type="text" data-cfg="vintedBase"></label>
            <label>Max results<input type="number" min="1" max="20" data-cfg="maxResults"></label>
            <label>Delay ms<input type="number" min="0" max="10000" data-cfg="requestDelayMs"></label>
          </div>
          <div class="tm-gr-inline" style="margin-top:10px; gap:12px;">
            <label><input type="checkbox" data-cfg="useGoogleBooks"> Google Books</label>
            <label><input type="checkbox" data-cfg="preferIsbnSearch"> Prefer ISBN</label>
            <label><input type="checkbox" data-cfg="strictAuthorMatch"> Strict author</label>
            <label><input type="checkbox" data-cfg="autoFetchVinted"> Auto fetch</label>
          </div>
          <div class="tm-gr-inline" style="margin-top:10px;">
            <button class="tm-gr-btn" data-role="save-config">Save</button>
          </div>
        </div>
      </div>
    `;

    const insertionPoint = host.querySelector('.BookPageMetadataSection, .BookPageTitleSection, section') || host.firstElementChild || host;
    insertionPoint.parentNode.insertBefore(root, insertionPoint.nextSibling);
    state.root = root;
  }

  function renderBookMeta(book, googleMeta) {
    const box = state.root.querySelector('[data-role="meta"]');
    const rows = [
      ['Title', book.title],
      ['Author', book.author],
      ['ISBN-13', book.isbn13 || '—'],
      ['ISBN-10', book.isbn10 || '—'],
      ['Publisher', googleMeta?.publisher || book.publisher || '—'],
      ['Published', googleMeta?.publishedDate || book.pubDate || '—'],
      ['Pages', googleMeta?.pageCount || book.pages || '—'],
      ['Categories', googleMeta?.categories?.join(', ') || '—'],
    ];
    box.innerHTML = rows.map(([k, v]) => `<div><strong>${escapeHtml(k)}:</strong> ${escapeHtml(String(v || '—'))}</div>`).join('');
  }

  function renderResults(items) {
    const status = state.root.querySelector('[data-role="status"]');
    const grid = state.root.querySelector('[data-role="results"]');

    if (!items.length) {
      status.hidden = false;
      status.className = 'tm-gr-empty';
      status.textContent = 'Aucun résultat Vinted suffisamment proche.';
      grid.hidden = true;
      grid.innerHTML = '';
      return;
    }

    status.hidden = true;
    grid.hidden = false;
    grid.innerHTML = items.map(item => {
      const badgeClass = item.score >= 80 ? 'tm-gr-score' : 'tm-gr-score tm-gr-low';
      return `
        <article class="tm-gr-card">
          <a href="${escapeAttr(item.href)}" target="_blank" rel="noopener noreferrer">
            <img src="${escapeAttr(item.image || '')}" alt="${escapeAttr(item.title || 'Vinted result')}" loading="lazy">
          </a>
          <div class="tm-gr-card-body">
            <div class="${badgeClass}">match ${item.score}</div>
            <div class="tm-gr-price">${escapeHtml(item.price ? item.price + ' €' : '—')}</div>
            <div class="tm-gr-title">${escapeHtml(item.title || 'Sans titre')}</div>
            <div class="tm-gr-meta">
              <div>${escapeHtml(item.total ? 'Total: ' + item.total + ' €' : '')}</div>
              <div>${escapeHtml(item.rawText.slice(0, 180))}</div>
            </div>
            <div class="tm-gr-links"><a class="tm-gr-btn" href="${escapeAttr(item.href)}" target="_blank" rel="noopener noreferrer">Open listing</a></div>
          </div>
        </article>`;
    }).join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  }
  function escapeAttr(s) { return escapeHtml(s); }

  async function fetchVinted(book) {
    const now = Date.now();
    const wait = Math.max(0, CONFIG.requestDelayMs - (now - state.lastFetchAt));
    if (wait) await sleep(wait);
    state.lastFetchAt = Date.now();

    const urls = buildVintedSearchUrls(book);
    const candidates = [urls.main, urls.fallbackTitleAuthor, urls.fallbackTitle].filter(Boolean);
    let best = [];

    for (const url of candidates) {
      const res = await request(url);
      const items = parseVintedSearchHtml(res.responseText, book);
      if (items.length) {
        best = items;
        if (items[0]?.score >= 80) break;
      }
    }
    return best;
  }

  async function refresh() {
    const status = state.root.querySelector('[data-role="status"]');
    const openVinted = state.root.querySelector('[data-role="open-vinted"]');
    const subtitle = state.root.querySelector('[data-role="subtitle"]');
    const googleBooksLink = state.root.querySelector('[data-role="google-books"]');
    const babelioLink = state.root.querySelector('[data-role="babelio"]');

    state.book = getBookData();
    const links = buildExternalLinks(state.book);
    openVinted.href = links.vinted;
    googleBooksLink.href = links.googleBooks;
    babelioLink.href = links.babelio;
    subtitle.textContent = `${state.book.title} — ${state.book.author || 'author unknown'}`;

    let googleMeta = null;
    status.hidden = false;
    status.className = 'tm-gr-loading';
    status.textContent = 'Loading metadata…';

    if (CONFIG.useGoogleBooks) {
      try { googleMeta = await fetchGoogleBooks(state.book); } catch (e) { log('google books fail', e); }
    }
    renderBookMeta(state.book, googleMeta);

    status.textContent = 'Searching Vinted…';
    try {
      const items = await fetchVinted(state.book);
      renderResults(items);
      if (items.length) {
        const min = items.map(i => Number(i.price)).filter(n => !Number.isNaN(n)).sort((a,b) => a-b)[0];
        status.hidden = false;
        status.className = 'tm-gr-loading';
        status.textContent = Number.isFinite(min) ? `Lowest visible price: ${min.toFixed(2)} €` : 'Results loaded';
      }
    } catch (e) {
      status.hidden = false;
      status.className = 'tm-gr-empty';
      status.textContent = `Vinted error: ${e?.message || e}`;
    }
  }

  function wireUi() {
    state.root.querySelector('[data-role="fetch"]').addEventListener('click', refresh);
    state.root.querySelector('[data-role="toggle-config"]').addEventListener('click', () => {
      const box = state.root.querySelector('[data-role="config-box"]');
      box.hidden = !box.hidden;
    });
    state.root.querySelector('[data-role="save-config"]').addEventListener('click', () => {
      qsa('[data-cfg]', state.root).forEach(el => {
        const key = el.dataset.cfg;
        CONFIG[key] = el.type === 'checkbox' ? el.checked : (el.type === 'number' ? Number(el.value) : el.value);
      });
      saveConfig();
      refresh();
    });

    qsa('[data-cfg]', state.root).forEach(el => {
      const key = el.dataset.cfg;
      if (el.type === 'checkbox') el.checked = !!CONFIG[key];
      else el.value = CONFIG[key];
    });
  }

  function init() {
    mount();
    wireUi();
    if (CONFIG.autoFetchVinted) refresh();
  }

  init();
})();
