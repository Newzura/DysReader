import { saveBookToLocalDb, getBookFromLocalDb, deleteBookFromLocalDb, getIndexedDbInstance } from './db.js';

const PETIT_PRINCE_ID = 'petit_prince_demo_999';
const SORT_KEY = 'dysreader_shelf_sort';
const SESSION_KEY = 'dysreader_session';
const COVER_VERSION = 2;
const MIN_COVER_BYTES = 10 * 1024;
const COVER_WORDS = ['cover', 'couv'];
const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
};

let libraryCallbacks = {};
let currentBookId = null;
let openedAt = 0;
let shelf = [];
let coverUrls = [];
let coversRunning = false;
let sessionChecked = false;
let pendingProgress = null;
let progressTimer = null;
const shelfView = { query: '', sort: 'recent' };

export function initLibraryCallbacks(callbacks = {}) {
  libraryCallbacks = callbacks;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function patchRecord(id, patch) {
  const db = getIndexedDbInstance();
  if (!db || !id) return;
  try {
    const store = db.transaction(['books'], 'readwrite').objectStore('books');
    const req = store.get(id);
    req.onsuccess = () => {
      if (req.result) store.put({ ...req.result, ...patch });
    };
  } catch (err) {
    console.warn('Mise à jour du livre impossible', err);
  }
}

/* ---------- Reprise de la lecture après rechargement de l'onglet ---------- */

function touchSession(id) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ id }));
  } catch (err) {
    // stockage indisponible
  }
}

function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch (err) {
    // stockage indisponible
  }
}

function restoreSession(records) {
  if (sessionChecked) return;
  sessionChecked = true;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return;
    const session = JSON.parse(raw);
    if (!session || !session.id) {
      clearSession();
      return;
    }
    if (records.some((r) => r.id === session.id)) openBook(session.id);
    else clearSession();
  } catch (err) {
    clearSession();
  }
}

function parseTitle(record) {
  if (record.metaTitle) return { title: record.metaTitle, author: record.metaAuthor || '' };
  let t = String(record.title || record.name || 'Sans titre').trim();
  if (t.toLowerCase().endsWith('.epub')) t = t.slice(0, -5);
  t = t.split('_').join(' ');
  if (record.id === PETIT_PRINCE_ID && !t.includes('-')) {
    t = 'Le Petit Prince - Antoine de Saint-Exupéry';
  }
  for (const sep of [' -- ', ' - ']) {
    const i = t.indexOf(sep);
    if (i > 0) return { title: t.slice(0, i).trim(), author: t.slice(i + sep.length).split(sep)[0].trim() };
  }
  return { title: t, author: '' };
}

function hueOf(text) {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

function initialsOf(title) {
  return title.split(' ').filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0]).join('').toUpperCase();
}

/* ---------- Extraction des métadonnées et de la couverture ---------- */

function dirOf(path) {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(0, i + 1) : '';
}

function baseNameOf(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}

function extOf(path) {
  const n = baseNameOf(path).toLowerCase();
  const i = n.lastIndexOf('.');
  return i >= 0 ? n.slice(i + 1) : '';
}

function stemOf(path) {
  const n = baseNameOf(path).toLowerCase();
  const i = n.lastIndexOf('.');
  return i > 0 ? n.slice(0, i) : n;
}

function isImagePath(path) {
  return Boolean(MIME_BY_EXT[extOf(path)]);
}

function mimeOf(path, declared) {
  if (declared && declared.startsWith('image/')) return declared;
  return MIME_BY_EXT[extOf(path)] || 'image/jpeg';
}

function resolvePath(dir, ref) {
  const clean = String(ref || '').split('#')[0].split('?')[0];
  if (!clean || clean.startsWith('data:')) return '';
  try {
    return decodeURIComponent(new URL(clean, 'http://x/' + dir).pathname.slice(1));
  } catch (err) {
    return '';
  }
}

async function imagesInPage(getFile, pagePath) {
  if (!pagePath) return [];
  if (isImagePath(pagePath)) return [pagePath];
  const file = getFile(pagePath);
  if (!file) return [];
  const html = new DOMParser().parseFromString(await file.async('string'), 'text/html');
  const dir = dirOf(pagePath);
  const refs = [];
  html.querySelectorAll('img[src]').forEach((n) => refs.push(n.getAttribute('src')));
  html.querySelectorAll('image').forEach((n) => refs.push(n.getAttribute('href') || n.getAttribute('xlink:href')));
  return refs.map((r) => resolvePath(dir, r)).filter(Boolean);
}

function loadImageElement(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image illisible')); };
    img.src = url;
  });
}

async function toThumbBlob(raw) {
  let source;
  let w;
  let h;
  try {
    source = await createImageBitmap(raw);
    w = source.width;
    h = source.height;
  } catch (err) {
    source = await loadImageElement(raw);
    w = source.naturalWidth || 240;
    h = source.naturalHeight || 360;
  }
  if (!w || !h) return null;
  const width = 240;
  const height = Math.round((h * width) / w);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(source, 0, 0, width, height);
  if (source.close) source.close();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}

// Cascade : image déclarée, id ou nom "cover", page de couverture (guide / 1er élément du spine),
// plus grosse image, première image du manifest, puis toute entrée de l'archive nommée "cover".
async function extractBookInfo(arrayBuffer) {
  const info = { blob: null, title: '', author: '' };
  const zip = await window.JSZip.loadAsync(arrayBuffer);
  const lower = new Map(Object.keys(zip.files).map((n) => [n.toLowerCase(), n]));
  const getFile = (p) => {
    if (!p) return null;
    const direct = zip.file(p);
    if (direct) return direct;
    const alt = lower.get(p.toLowerCase());
    return alt ? zip.file(alt) : null;
  };

  const parser = new DOMParser();
  const containerFile = getFile('META-INF/container.xml');
  if (!containerFile) return info;
  const container = parser.parseFromString(await containerFile.async('string'), 'application/xml');
  const opfPath = container.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
  const opfFile = getFile(opfPath);
  if (!opfFile) return info;

  const opf = parser.parseFromString(await opfFile.async('string'), 'application/xml');
  const opfDir = dirOf(opfPath);
  const tags = (name) => Array.from(opf.getElementsByTagNameNS('*', name));

  info.title = (tags('title')[0]?.textContent || '').trim();
  info.author = tags('creator').map((n) => (n.textContent || '').trim()).filter(Boolean).join(', ');

  const items = tags('item').map((n) => ({
    id: n.getAttribute('id') || '',
    type: n.getAttribute('media-type') || '',
    props: (n.getAttribute('properties') || '').split(' '),
    path: resolvePath(opfDir, n.getAttribute('href')),
  }));
  const itemById = (id) => items.find((i) => i.id === id);
  const images = items.filter((i) => i.path && (i.type.startsWith('image/') || isImagePath(i.path)));
  const sizeOf = (p) => getFile(p)?._data?.uncompressedSize || 0;

  const candidates = [];
  const seen = new Set();
  const add = (path) => {
    if (path && !seen.has(path)) {
      seen.add(path);
      candidates.push(path);
    }
  };

  const declared = images.find((i) => i.props.includes('cover-image'));
  if (declared) add(declared.path);

  const metaCover = tags('meta').find((n) => n.getAttribute('name') === 'cover');
  const metaItem = metaCover ? itemById(metaCover.getAttribute('content')) : null;
  if (metaItem) {
    if (images.includes(metaItem)) add(metaItem.path);
    else (await imagesInPage(getFile, metaItem.path)).forEach(add);
  }

  images.filter((i) => i.id.toLowerCase().includes('cover')).forEach((i) => add(i.path));
  images.filter((i) => COVER_WORDS.includes(stemOf(i.path))).forEach((i) => add(i.path));
  images.filter((i) => COVER_WORDS.some((w) => stemOf(i.path).includes(w))).forEach((i) => add(i.path));

  const guideCover = tags('reference').find((n) => (n.getAttribute('type') || '').toLowerCase() === 'cover');
  if (guideCover) {
    (await imagesInPage(getFile, resolvePath(opfDir, guideCover.getAttribute('href')))).forEach(add);
  }

  const firstRef = tags('itemref')[0];
  const firstItem = firstRef ? itemById(firstRef.getAttribute('idref')) : null;
  if (firstItem) (await imagesInPage(getFile, firstItem.path)).forEach(add);

  const imagePaths = images.map((i) => i.path);
  imagePaths.filter((p) => sizeOf(p) >= MIN_COVER_BYTES).sort((a, b) => sizeOf(b) - sizeOf(a)).forEach(add);
  imagePaths.filter((p) => sizeOf(p) === 0).forEach(add);
  Object.keys(zip.files).filter((n) => isImagePath(n) && n.toLowerCase().includes('cover')).forEach(add);

  for (const path of candidates.slice(0, 12)) {
    const file = getFile(path);
    if (!file) continue;
    try {
      const bytes = await file.async('uint8array');
      const declaredType = items.find((i) => i.path === path)?.type;
      const raw = new Blob([bytes], { type: mimeOf(path, declaredType) });
      const thumb = await toThumbBlob(raw);
      if (thumb) {
        info.blob = thumb;
        break;
      }
    } catch (err) {
      // candidat suivant
    }
  }
  return info;
}

function openBook(id) {
  currentBookId = id;
  openedAt = Date.now();
  touchSession(id);
  if (libraryCallbacks.loadLocalBook) libraryCallbacks.loadLocalBook(id);
}

function buildCard(entry) {
  const { r, title, author } = entry;
  const pct = Math.round((r.progress || 0) * 100);
  const status = pct >= 99 ? 'Terminé' : pct > 0 ? pct + ' %' : 'Nouveau';

  const card = el('article', 'book-card');
  const open = el('button', 'book-card-open');
  open.type = 'button';
  open.setAttribute('aria-label', 'Ouvrir ' + title);

  const cover = el('div', 'book-cover');
  cover.style.setProperty('--hue', String(hueOf(title)));
  if (r.cover instanceof Blob) {
    const img = document.createElement('img');
    const url = URL.createObjectURL(r.cover);
    coverUrls.push(url);
    img.src = url;
    img.alt = '';
    img.loading = 'lazy';
    cover.appendChild(img);
  } else {
    cover.appendChild(el('span', 'book-cover-initials', initialsOf(title)));
  }
  cover.appendChild(el('span', 'book-status', status));

  const meta = el('div', 'book-meta');
  meta.appendChild(el('span', 'book-title', title));
  if (author) meta.appendChild(el('span', 'book-author', author));

  const bar = el('div', 'book-progress');
  const fill = el('span');
  fill.style.width = pct + '%';
  bar.appendChild(fill);

  open.append(cover, meta, bar);
  open.addEventListener('click', () => openBook(r.id));

  const del = el('button', 'book-card-delete', '🗑');
  del.type = 'button';
  del.title = 'Supprimer de la bibliothèque';
  del.setAttribute('aria-label', 'Supprimer ' + title);
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!confirm('Supprimer ce livre de la bibliothèque locale ?')) return;
    deleteBookFromLocalDb(r.id).then(() => {
      if (currentBookId === r.id) currentBookId = null;
      clearSession();
      loadBookShelf();
      if (libraryCallbacks.onBookDeleted) libraryCallbacks.onBookDeleted(r.id);
    });
  });

  card.append(open, del);
  return card;
}

function renderShelf() {
  const container = document.getElementById('bookShelf');
  if (!container) return;
  coverUrls.forEach((u) => URL.revokeObjectURL(u));
  coverUrls = [];

  const q = shelfView.query.trim().toLowerCase();
  const items = shelf
    .map((r) => ({ r, ...parseTitle(r) }))
    .filter((x) => !q || (x.title + ' ' + x.author).toLowerCase().includes(q));

  items.sort((a, b) => {
    if (shelfView.sort === 'title') return a.title.localeCompare(b.title, 'fr', { sensitivity: 'base' });
    if (shelfView.sort === 'progress') return (b.r.progress || 0) - (a.r.progress || 0);
    return (b.r.lastReadAt || b.r.savedAt || 0) - (a.r.lastReadAt || a.r.savedAt || 0);
  });

  const count = document.getElementById('shelfCount');
  if (count) count.textContent = String(shelf.length);

  container.replaceChildren();
  if (!items.length) {
    container.appendChild(el('div', 'shelf-empty', shelf.length ? 'Aucun livre ne correspond à la recherche.' : 'Aucun livre enregistré. Ajoutez un EPUB avec le bouton de gauche.'));
    return;
  }
  items.forEach((x) => container.appendChild(buildCard(x)));
}

async function resolveCovers(ids) {
  if (coversRunning || !ids.length) return;
  if (!window.JSZip) {
    console.warn('[DysReader] JSZip introuvable (assets/js/jszip.min.js non servi) : couvertures ignorées.');
    return;
  }
  coversRunning = true;
  try {
    for (const id of ids) {
      let info = { blob: null, title: '', author: '' };
      try {
        const record = await getBookFromLocalDb(id);
        if (record && record.data) info = await extractBookInfo(record.data);
      } catch (err) {
        console.warn('[DysReader] Extraction impossible pour', id, err);
      }
      const patch = { cover: info.blob, metaTitle: info.title, metaAuthor: info.author, coverVersion: COVER_VERSION };
      patchRecord(id, patch);
      const entry = shelf.find((b) => b.id === id);
      if (entry) {
        Object.assign(entry, patch);
        renderShelf();
      }
    }
  } finally {
    coversRunning = false;
  }
}

export function loadBookShelf() {
  const db = getIndexedDbInstance();
  const container = document.getElementById('bookShelf');
  if (!db || !container) return;

  const found = [];
  const missingCover = [];
  const request = db.transaction(['books'], 'readonly').objectStore('books').openCursor();
  request.onsuccess = (event) => {
    const cursor = event.target.result;
    if (cursor) {
      const { data, ...meta } = cursor.value;
      found.push(meta);
      if ((meta.coverVersion || 0) < COVER_VERSION) missingCover.push(meta.id);
      cursor.continue();
    } else {
      shelf = found;
      renderShelf();
      restoreSession(found);
      resolveCovers(missingCover);
    }
  };
}

function flushProgress() {
  clearTimeout(progressTimer);
  progressTimer = null;
  if (!pendingProgress) return;
  const { id, progress } = pendingProgress;
  pendingProgress = null;
  patchRecord(id, { progress, lastReadAt: Date.now() });
  touchSession(id);
}

function bindShelfUi() {
  const search = document.getElementById('shelfSearch');
  const sort = document.getElementById('shelfSort');
  if (search) {
    search.addEventListener('input', () => {
      shelfView.query = search.value;
      renderShelf();
    });
  }
  if (sort) {
    sort.value = localStorage.getItem(SORT_KEY) || 'recent';
    shelfView.sort = sort.value || 'recent';
    sort.addEventListener('change', () => {
      shelfView.sort = sort.value;
      localStorage.setItem(SORT_KEY, sort.value);
      renderShelf();
    });
  }
  const about = document.getElementById('btnAbout');
  if (about) {
    about.addEventListener('click', () => {
      const modal = document.getElementById('aboutModal');
      modal.showModal();
      modal.scrollTop = 0;
    });
  }
}

document.addEventListener('relocate', (e) => {
  if (!currentBookId || Date.now() - openedAt < 700) return;
  const fraction = e.detail && e.detail.fraction;
  if (typeof fraction !== 'number') return;
  pendingProgress = { id: currentBookId, progress: Math.min(1, Math.max(0, fraction)) };
  clearTimeout(progressTimer);
  progressTimer = setTimeout(flushProgress, 600);
}, true);

let wasLibrary = document.body.classList.contains('view-library');
new MutationObserver(() => {
  const isLibrary = document.body.classList.contains('view-library');
  if (isLibrary && !wasLibrary) {
    flushProgress();
    loadBookShelf();
  }
  wasLibrary = isLibrary;
}).observe(document.body, { attributes: true, attributeFilter: ['class'] });

window.addEventListener('pagehide', flushProgress);

bindShelfUi();

export function initFileLoader() {
  const fileInput = document.getElementById('fileInput');
  const fabAddBook = document.getElementById('fabAddBook');
  const libraryView = document.getElementById('libraryView');

  function handleFile(file) {
    if (!file) return;

    const bookTitleEl = document.getElementById('readerBookTitle');
    if (bookTitleEl) bookTitleEl.textContent = 'Ouverture...';

    const reader = new FileReader();
    reader.onload = function (evt) {
      const arrayBuffer = evt.target.result;
      const id = file.name.split(' ').join('_') + '_' + file.size;

      saveBookToLocalDb(id, file.name, file.name, arrayBuffer)
        .then(() => {
          loadBookShelf();
        })
        .catch(() => {
          currentBookId = null;
          if (libraryCallbacks.loadBookFromArrayBuffer) libraryCallbacks.loadBookFromArrayBuffer(arrayBuffer, file.name);
        });
    };
    reader.readAsArrayBuffer(file);
  }

  // Gestion du FAB
  if (fabAddBook) {
    fabAddBook.addEventListener('click', () => {
      if (fileInput) fileInput.click();
    });
  }

  // Gestion du fileInput
  if (fileInput) {
    fileInput.addEventListener('change', (e) => {
      handleFile(e.target.files[0]);
      e.target.value = '';
    });
  }

  // Drag & drop sur toute la zone de la bibliothèque
  if (libraryView) {
    ['dragenter', 'dragover'].forEach((eventName) => {
      libraryView.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        libraryView.style.outline = '3px dashed var(--primary-color)';
        libraryView.style.outlineOffset = '-10px';
      }, false);
    });

    ['dragleave', 'drop'].forEach((eventName) => {
      libraryView.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        libraryView.style.outline = 'none';
        libraryView.style.outlineOffset = '0';
      }, false);
    });

    libraryView.addEventListener('drop', (e) => {
      const files = e.dataTransfer.files;
      if (files && files.length > 0) {
        // Vérifier que c'est un fichier EPUB
        const file = files[0];
        if (file.name.endsWith('.epub') || file.type === 'application/epub+zip') {
          handleFile(file);
        } else {
          alert('Seuls les fichiers EPUB sont supportés.');
        }
      }
    }, false);
  }
}
