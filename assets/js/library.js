import { saveBookToLocalDb, getBookFromLocalDb, deleteBookFromLocalDb, getIndexedDbInstance } from './db.js';

const PETIT_PRINCE_ID = 'petit_prince_demo_999';
const SORT_KEY = 'dysreader_shelf_sort';

let libraryCallbacks = {};
let currentBookId = null;
let openedAt = 0;
let shelf = [];
let coverUrls = [];
let coversRunning = false;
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

function parseTitle(record) {
  let t = String(record.title || record.name || 'Sans titre').trim();
  if (t.toLowerCase().endsWith('.epub')) t = t.slice(0, -5);
  t = t.split('_').join(' ');
  if (record.id === PETIT_PRINCE_ID && !t.includes('-')) {
    t = 'Le Petit Prince - Antoine de Saint-Exupéry';
  }
  const i = t.indexOf(' - ');
  return i > 0
    ? { title: t.slice(0, i).trim(), author: t.slice(i + 3).trim() }
    : { title: t, author: '' };
}

function hueOf(text) {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

function initialsOf(title) {
  return title.split(' ').filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0]).join('').toUpperCase();
}

async function extractCoverBlob(arrayBuffer) {
  if (!window.JSZip) return null;
  const zip = await window.JSZip.loadAsync(arrayBuffer);
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) return null;
  const parser = new DOMParser();
  const container = parser.parseFromString(await containerFile.async('string'), 'application/xml');
  const opfPath = container.querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) return null;
  const opfFile = zip.file(opfPath);
  if (!opfFile) return null;
  const opf = parser.parseFromString(await opfFile.async('string'), 'application/xml');
  const items = Array.from(opf.querySelectorAll('manifest > item'));
  const typeOf = (i) => i.getAttribute('media-type') || '';

  let item = items.find((i) => (i.getAttribute('properties') || '').split(' ').includes('cover-image'));
  if (!item) {
    const coverId = opf.querySelector('metadata > meta[name=cover]')?.getAttribute('content');
    if (coverId) item = items.find((i) => i.getAttribute('id') === coverId);
  }
  if (!item) {
    item = items.find((i) => typeOf(i).startsWith('image/') && /cover/i.test((i.getAttribute('id') || '') + (i.getAttribute('href') || '')));
  }
  if (!item || !typeOf(item).startsWith('image/')) return null;

  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const path = decodeURIComponent(new URL(base + item.getAttribute('href'), 'http://x/').pathname.slice(1));
  const imageFile = zip.file(path);
  if (!imageFile) return null;

  const raw = new Blob([await imageFile.async('uint8array')], { type: typeOf(item) });
  const bitmap = await createImageBitmap(raw);
  const width = 240;
  const height = Math.round((bitmap.height * width) / bitmap.width);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}

function openBook(id) {
  currentBookId = id;
  openedAt = Date.now();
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
  if (coversRunning) return;
  coversRunning = true;
  try {
    for (const id of ids) {
      let blob = null;
      try {
        const record = await getBookFromLocalDb(id);
        if (record && record.data) blob = await extractCoverBlob(record.data);
      } catch (err) {
        blob = null;
      }
      patchRecord(id, { cover: blob, coverChecked: true });
      const entry = shelf.find((b) => b.id === id);
      if (entry) {
        entry.cover = blob;
        entry.coverChecked = true;
        if (blob) renderShelf();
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
      if (!meta.coverChecked) missingCover.push(meta.id);
      cursor.continue();
    } else {
      shelf = found;
      renderShelf();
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
  const uploadLabel = document.querySelector('.upload');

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
          openBook(id);
        })
        .catch(() => {
          currentBookId = null;
          if (libraryCallbacks.loadBookFromArrayBuffer) libraryCallbacks.loadBookFromArrayBuffer(arrayBuffer, file.name);
        });
    };
    reader.readAsArrayBuffer(file);
  }

  if (fileInput) {
    fileInput.addEventListener('change', (e) => {
      handleFile(e.target.files[0]);
      e.target.value = '';
    });
  }

  if (uploadLabel) {
    ['dragenter', 'dragover'].forEach((eventName) => {
      uploadLabel.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadLabel.style.borderColor = 'var(--primary-color)';
        uploadLabel.style.backgroundColor = 'var(--primary-bg-light)';
      }, false);
    });

    ['dragleave', 'drop'].forEach((eventName) => {
      uploadLabel.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadLabel.style.borderColor = 'var(--border-color)';
        uploadLabel.style.backgroundColor = 'var(--bg-color)';
      }, false);
    });

    uploadLabel.addEventListener('drop', (e) => {
      const files = e.dataTransfer.files;
      if (files && files.length > 0) handleFile(files[0]);
    }, false);
  }
}
