import { settings } from './config.js';
import { Overlayer } from './overlayer.js';
import { FootnoteHandler } from './footnotes.js';
import { togglePanel } from './ui.js';

const NL = String.fromCharCode(10);
const COLORS = [
  ['yellow', '#facc15', 'Jaune'],
  ['green', '#4ade80', 'Vert'],
  ['blue', '#60a5fa', 'Bleu'],
  ['pink', '#f472b6', 'Rose'],
];
const TARGET_LANGS = [
  ['en', 'EN'], ['fr', 'FR'], ['es', 'ES'], ['de', 'DE'], ['it', 'IT'], ['pt', 'PT'], ['ar', 'AR'],
];
const HEADER_LABELS = [
  ['btnBackToLibrary', '←', 'Bibliothèque'],
  ['btnToggleToc', '☰', 'Sommaire'],
  ['btnToggleSettings', 'Aa', 'Réglages'],
  ['btnToggleTts', '🔊', 'Voix'],
];
const ONLINE_KEY = 'dysreader_online_ok';
const TARGET_KEY = 'dysreader_translate_target';

let view = null;
let bookKey = 'tmp';
let bookTitle = '';
let data = { highlights: [], bookmarks: [] };
let current = null;
let editing = null;
let lookupState = null;
let notesTab = 'pages';
let searchToken = 0;
let searchActive = false;
let navUntil = 0;
let uiReady = false;
const refs = {};
const sectionDocs = new Map();
const footnotes = new FootnoteHandler();

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const colorHex = (name) => (COLORS.find((c) => c[0] === name) || COLORS[0])[1];
const colorLabel = (name) => (COLORS.find((c) => c[0] === name) || COLORS[0])[2];

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function button(className, text, title, onClick) {
  const b = h('button', className, text);
  b.type = 'button';
  if (title) {
    b.title = title;
    b.setAttribute('aria-label', title);
  }
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

function plainText(html) {
  return new DOMParser().parseFromString(html || '', 'text/html').body.textContent.trim();
}

function storageKey() {
  return 'dysreader_notes_' + bookKey;
}

function loadData() {
  data = { highlights: [], bookmarks: [] };
  try {
    const raw = localStorage.getItem(storageKey());
    if (raw) data = { ...data, ...JSON.parse(raw) };
  } catch (err) {
    console.warn('Notes illisibles', err);
  }
  if (!Array.isArray(data.highlights)) data.highlights = [];
  if (!Array.isArray(data.bookmarks)) data.bookmarks = [];
}

function saveData() {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(data));
  } catch (err) {
    console.warn('Sauvegarde des notes impossible', err);
  }
}

function makePanel(id, title) {
  const root = h('div', 'floating-panel hidden');
  root.id = id;
  const head = h('div', 'panel-header');
  const close = button('close-panel-btn', '✕', 'Fermer', () => root.classList.add('hidden'));
  close.setAttribute('data-close', id);
  head.append(h('h3', null, title), close);
  const body = h('div', 'panel-body');
  root.append(head, body);
  return { root, body };
}

function viewportRect(doc, range) {
  const r = range.getBoundingClientRect();
  const frame = doc.defaultView.frameElement ? doc.defaultView.frameElement.getBoundingClientRect() : { left: 0, top: 0 };
  return {
    left: r.left + frame.left,
    right: r.right + frame.left,
    top: r.top + frame.top,
    bottom: r.bottom + frame.top,
    width: r.width,
    height: r.height,
  };
}

function placeNear(node, rect, width, height) {
  const margin = 8;
  let left = rect ? rect.left : (window.innerWidth - width) / 2;
  let top = rect ? rect.bottom + margin : (window.innerHeight - height) / 2;
  if (top + height > window.innerHeight - margin) {
    top = Math.max(margin, (rect ? rect.top : window.innerHeight) - height - margin);
  }
  left = Math.min(Math.max(margin, left), window.innerWidth - width - margin);
  node.style.left = left + 'px';
  node.style.top = top + 'px';
}

function confirmOnline() {
  if (localStorage.getItem(ONLINE_KEY) === '1') return true;
  const ok = window.confirm(`Le texte choisi sera envoyé à Wiktionary (définitions) ou MyMemory (traductions). Continuer ?`);
  if (ok) localStorage.setItem(ONLINE_KEY, '1');
  return ok;
}

function clearSearchMarks() {
  searchToken += 1;
  searchActive = false;
  if (refs.searchResults) refs.searchResults.replaceChildren();
  if (refs.searchStatus) refs.searchStatus.textContent = '';
  if (!view) return;
  try {
    view.clearSearch();
  } catch (err) {
    console.warn(err);
  }
}

function compactHeader() {
  HEADER_LABELS.forEach(([id, label, title]) => {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = label;
    node.title = title;
    node.setAttribute('aria-label', title);
  });
}

/* ---------- Interface ---------- */

function buildUi() {
  if (uiReady) return;
  uiReady = true;

  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('../reader-tools.css', import.meta.url).href;
  document.head.appendChild(css);

  const root = document.getElementById('readerView') || document.body;
  const right = document.querySelector('.reader-header-right');

  compactHeader();
  
  // Vérifier si les boutons existent déjà dans le HTML
  let btnSearch = document.getElementById('btnToggleSearch');
  let btnNotes = document.getElementById('btnToggleNotes');
  
  if (!btnSearch) {
    btnSearch = button('btn btn-icon btn-secondary', '🔍', 'Rechercher');
    btnSearch.id = 'btnToggleSearch';
    if (right) right.prepend(btnSearch);
  }
  
  if (!btnNotes) {
    btnNotes = button('btn btn-icon btn-secondary', '🔖', 'Notes');
    btnNotes.id = 'btnToggleNotes';
    if (right) right.prepend(btnNotes);
  }
  
  refs.btnSearch = btnSearch;
  refs.btnNotes = btnNotes;

  const search = makePanel('panelSearch', 'Recherche');
  refs.panelSearch = search.root;
  const form = h('form', 'tool-form');
  refs.searchInput = h('input');
  refs.searchInput.type = 'text';
  refs.searchInput.placeholder = 'Rechercher…';
  refs.searchInput.setAttribute('aria-label', 'Rechercher dans le livre');
  const go = button('icon-btn', '🔍', 'Chercher');
  go.type = 'submit';
  const clear = button('icon-btn', '✕', 'Effacer', () => {
    clearSearchMarks();
    refs.searchInput.value = '';
    refs.searchInput.focus();
  });
  form.append(refs.searchInput, go, clear);
  refs.searchStatus = h('div', 'tool-status');
  refs.searchResults = h('div', 'tool-list');
  search.body.append(form, refs.searchStatus, refs.searchResults);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    runSearch(refs.searchInput.value.trim());
  });

  const notes = makePanel('panelNotes', 'Notes');
  refs.panelNotes = notes.root;
  refs.tabPages = button('tool-tab', '', null, () => setTab('pages'));
  refs.tabNotes = button('tool-tab', '', null, () => setTab('notes'));
  const tabs = h('div', 'tool-tabs');
  tabs.append(refs.tabPages, refs.tabNotes);
  refs.notesList = h('div', 'tool-list');
  const foot = h('div', 'tool-actions');
  foot.append(
    button('btn', '🔖 Marquer', 'Ajouter un marque-page ici', addBookmark),
    button('btn', '⬇ Export', 'Exporter en Markdown', exportMarkdown)
  );
  notes.body.append(tabs, refs.notesList, foot);

  refs.btnSearch.addEventListener('click', () => {
    togglePanel('panelSearch');
    if (!refs.panelSearch.classList.contains('hidden')) refs.searchInput.focus();
  });
  refs.btnNotes.addEventListener('click', () => {
    togglePanel('panelNotes');
    renderNotes();
  });

  refs.toolbar = h('div', 'sel-toolbar hidden');
  COLORS.forEach(([name, hex, label]) => {
    const dot = button('sel-dot', '', 'Surligner en ' + label.toLowerCase(), () => addHighlight(name));
    dot.style.background = hex;
    refs.toolbar.appendChild(dot);
  });
  refs.toolbar.append(
    button('sel-btn', '📝', 'Ajouter une note', () => {
      const anchor = current ? current.rect : null;
      const item = addHighlight('yellow');
      if (item) openEditor(item, anchor);
    }),
    button('sel-btn', '📖', 'Définition', () => {
      const t = current && current.text;
      hideToolbar();
      if (t) showLookup('define', t);
    }),
    button('sel-btn', '🌐', 'Traduire', () => {
      const t = current && current.text;
      hideToolbar();
      if (t) showLookup('translate', t);
    })
  );

  refs.editor = h('div', 'note-pop hidden');
  refs.editorText = h('textarea');
  refs.editorText.rows = 3;
  refs.editorText.placeholder = 'Note…';
  const colorRow = h('div', 'note-colors');
  COLORS.forEach(([name, hex, label]) => {
    const dot = button('sel-dot', '', 'Couleur : ' + label.toLowerCase(), () => {
      if (!editing) return;
      editing.color = name;
      saveData();
      redraw(editing);
      renderNotes();
    });
    dot.style.background = hex;
    colorRow.appendChild(dot);
  });
  const actions = h('div', 'note-actions');
  actions.append(
    button('btn btn-primary', 'OK', 'Enregistrer', () => closeEditor(true)),
    button('btn', '🗑', 'Supprimer', () => {
      const id = editing && editing.id;
      closeEditor(false);
      if (id) removeHighlight(id);
    })
  );
  refs.editor.append(colorRow, refs.editorText, actions);

  refs.lookup = h('div', 'lookup-pop hidden');
  const lookupHead = h('div', 'pop-head');
  refs.lookupTitle = h('strong', null, 'Définition');
  refs.lookupTarget = h('select', 'lookup-target');
  refs.lookupTarget.setAttribute('aria-label', 'Langue cible');
  TARGET_LANGS.forEach(([code, label]) => {
    const option = h('option', null, label);
    option.value = code;
    refs.lookupTarget.appendChild(option);
  });
  refs.lookupTarget.value = localStorage.getItem(TARGET_KEY) || (settings.lang === 'en' ? 'fr' : 'en');
  refs.lookupTarget.addEventListener('change', () => {
    localStorage.setItem(TARGET_KEY, refs.lookupTarget.value);
    if (lookupState && lookupState.kind === 'translate') showLookup('translate', lookupState.text);
  });
  lookupHead.append(
    refs.lookupTitle,
    refs.lookupTarget,
    button('close-panel-btn', '✕', 'Fermer', () => refs.lookup.classList.add('hidden'))
  );
  refs.lookupBody = h('div', 'pop-body');
  refs.lookup.append(lookupHead, refs.lookupBody);

  refs.footPop = h('div', 'footnote-pop hidden');
  const fnHead = h('div', 'pop-head');
  fnHead.append(h('strong', null, 'Note'), button('close-panel-btn', '✕', 'Fermer', closeFootnote));
  refs.footBody = h('div', 'fn-body');
  refs.footPop.append(fnHead, refs.footBody);

  footnotes.addEventListener('before-render', (e) => {
    const fv = e.detail.view;
    fv.addEventListener('link', (ev) => {
      ev.preventDefault();
      closeFootnote();
      if (view) view.goTo(ev.detail.href);
    });
    refs.footBody.replaceChildren(fv);
    refs.footPop.classList.remove('hidden');
    if (fv.renderer) {
      fv.renderer.setAttribute('flow', 'scrolled');
      fv.renderer.setAttribute('gap', '4%');
      fv.renderer.setAttribute('margin', '8px');
      fv.renderer.setAttribute('max-inline-size', '900px');
    }
  });

  root.append(search.root, notes.root, refs.toolbar, refs.editor, refs.lookup, refs.footPop);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllPopups();
  });

  renderNotes();
}

function hideToolbar() {
  if (refs.toolbar) refs.toolbar.classList.add('hidden');
  current = null;
}

function closeFootnote() {
  if (!refs.footPop) return;
  refs.footPop.classList.add('hidden');
  refs.footBody.replaceChildren();
}

function closeAllPopups() {
  hideToolbar();
  closeEditor(true);
  closeFootnote();
  if (refs.lookup) refs.lookup.classList.add('hidden');
}

/* ---------- Selection, surlignages, notes ---------- */

function showToolbar(doc, index) {
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    hideToolbar();
    return;
  }
  const text = sel.toString().trim();
  if (!text) {
    hideToolbar();
    return;
  }
  const range = sel.getRangeAt(0).cloneRange();
  const rect = viewportRect(doc, range);
  current = { doc, index, range, text, rect };
  refs.toolbar.classList.remove('hidden');
  const width = refs.toolbar.offsetWidth || 260;
  const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);
  const top = Math.max(8, rect.top - 56);
  refs.toolbar.style.left = left + 'px';
  refs.toolbar.style.top = top + 'px';
}

function sectionLabel() {
  const loc = view && view.lastLocation;
  return (loc && loc.tocItem && loc.tocItem.label ? loc.tocItem.label.trim() : '') || '';
}

function addHighlight(color) {
  if (!current || !view) return null;
  const cfi = view.getCFI(current.index, current.range);
  const item = {
    id: uid(),
    cfi,
    color,
    note: '',
    text: current.text.slice(0, 600),
    index: current.index,
    label: sectionLabel(),
    created: Date.now(),
  };
  data.highlights.push(item);
  saveData();
  view.addAnnotation({ value: cfi, color, note: '' }).catch((err) => console.warn(err));
  const sel = current.doc.getSelection();
  if (sel) sel.removeAllRanges();
  hideToolbar();
  renderNotes();
  return item;
}

function redraw(item) {
  if (!view) return;
  view.deleteAnnotation({ value: item.cfi })
    .then(() => view.addAnnotation({ value: item.cfi, color: item.color, note: item.note }))
    .catch((err) => console.warn(err));
}

function removeHighlight(id) {
  const item = data.highlights.find((x) => x.id === id);
  if (!item) return;
  data.highlights = data.highlights.filter((x) => x.id !== id);
  saveData();
  if (view) view.deleteAnnotation({ value: item.cfi }).catch(() => {});
  renderNotes();
}

function openEditor(item, anchor) {
  editing = item;
  refs.editorText.value = item.note || '';
  const width = Math.min(320, window.innerWidth - 16);
  refs.editor.style.width = width + 'px';
  placeNear(refs.editor, anchor, width, 190);
  refs.editor.classList.remove('hidden');
  refs.editorText.focus();
}

function closeEditor(save) {
  if (editing && save) {
    const value = refs.editorText.value.trim();
    if (value !== (editing.note || '')) {
      editing.note = value;
      saveData();
      renderNotes();
    }
  }
  editing = null;
  if (refs.editor) refs.editor.classList.add('hidden');
}

/* ---------- Marque-pages, liste, export ---------- */

function setTab(tab) {
  notesTab = tab;
  renderNotes();
}

function addBookmark() {
  const loc = view && view.lastLocation;
  if (!loc || !loc.cfi) return;
  notesTab = 'pages';
  if (!data.bookmarks.some((b) => b.cfi === loc.cfi)) {
    const label = (loc.tocItem && loc.tocItem.label ? loc.tocItem.label.trim() : '') || 'Page ' + Math.round((loc.fraction || 0) * 100) + ' %';
    data.bookmarks.push({ id: uid(), cfi: loc.cfi, label, fraction: loc.fraction || 0, created: Date.now() });
    saveData();
  }
  renderNotes();
}

function renderNotes() {
  if (!refs.notesList) return;
  refs.tabPages.textContent = 'Pages ' + data.bookmarks.length;
  refs.tabNotes.textContent = 'Notes ' + data.highlights.length;
  refs.tabPages.classList.toggle('active', notesTab === 'pages');
  refs.tabNotes.classList.toggle('active', notesTab === 'notes');
  refs.notesList.replaceChildren();

  if (notesTab === 'pages') {
    if (!data.bookmarks.length) refs.notesList.appendChild(h('div', 'tool-empty', 'Aucun marque-page'));
    data.bookmarks.slice().sort((a, b) => (a.fraction || 0) - (b.fraction || 0)).forEach((b) => {
      const row = h('div', 'tool-row');
      const main = button('tool-main', '', null, () => view && view.goTo(b.cfi));
      main.append(h('span', 'tool-excerpt', b.label), h('span', 'tool-sub', Math.round((b.fraction || 0) * 100) + ' %'));
      row.append(
        main,
        button('tool-del', '✕', 'Supprimer', () => {
          data.bookmarks = data.bookmarks.filter((x) => x.id !== b.id);
          saveData();
          renderNotes();
        })
      );
      refs.notesList.appendChild(row);
    });
    return;
  }

  if (!data.highlights.length) refs.notesList.appendChild(h('div', 'tool-empty', 'Aucun surlignage'));
  data.highlights.slice().sort((a, b) => (a.index - b.index) || (a.created - b.created)).forEach((item) => {
    const row = h('div', 'tool-row');
    const stripe = h('span', 'tool-color');
    stripe.style.background = colorHex(item.color);
    const main = button('tool-main', '', null, () => view && view.goTo(item.cfi));
    main.append(h('span', 'tool-excerpt', item.text));
    if (item.note) main.append(h('span', 'tool-note', item.note));
    row.append(
      stripe,
      main,
      button('tool-del', '✏️', 'Modifier', () => openEditor(item, null)),
      button('tool-del', '✕', 'Supprimer', () => removeHighlight(item.id))
    );
    refs.notesList.appendChild(row);
  });
}

function exportMarkdown() {
  const lines = [
    '# ' + (bookTitle || 'Livre'),
    '',
    '_Exporté depuis DysReader le ' + new Date().toLocaleDateString('fr-FR') + '_',
    '',
  ];
  if (data.bookmarks.length) {
    lines.push('## Marque-pages', '');
    data.bookmarks.slice().sort((a, b) => (a.fraction || 0) - (b.fraction || 0)).forEach((b) => {
      lines.push('- ' + b.label + ' (' + Math.round((b.fraction || 0) * 100) + ' %)');
    });
    lines.push('');
  }
  if (data.highlights.length) {
    lines.push('## Surlignages et notes', '');
    data.highlights.slice().sort((a, b) => (a.index - b.index) || (a.created - b.created)).forEach((item) => {
      if (item.label) lines.push('### ' + item.label);
      lines.push('> ' + item.text.split(NL).join(' ') + ' (' + colorLabel(item.color).toLowerCase() + ')');
      if (item.note) lines.push('', '**Note :** ' + item.note.split(NL).join(' '));
      lines.push('');
    });
  }
  const blob = new Blob([lines.join(NL)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = (bookTitle || 'livre').split(' ').join('_') + '-notes.md';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- Recherche ---------- */

function addSearchResult(item) {
  const row = button('tool-row tool-result', '', null, () => {
    navUntil = Date.now() + 1500;
    if (view) view.goTo(item.cfi);
  });
  const text = h('span', 'tool-excerpt');
  text.append(
    document.createTextNode(item.excerpt.pre),
    h('mark', null, item.excerpt.match),
    document.createTextNode(item.excerpt.post)
  );
  row.appendChild(text);
  refs.searchResults.appendChild(row);
}

async function runSearch(query) {
  if (!view || !query) return;
  const token = ++searchToken;
  searchActive = true;
  refs.searchResults.replaceChildren();
  refs.searchStatus.textContent = '…';
  let count = 0;
  try {
    const iterator = view.search({
      query,
      defaultLocale: settings.lang,
      matchCase: false,
      matchDiacritics: false,
      matchWholeWords: false,
    });
    for await (const res of iterator) {
      if (token !== searchToken) return;
      if (res === 'done') break;
      if (res.progress !== undefined) {
        refs.searchStatus.textContent = Math.round(res.progress * 100) + ' %';
        continue;
      }
      if (res.subitems) {
        refs.searchResults.appendChild(h('div', 'tool-group', res.label || 'Section'));
        res.subitems.forEach((item) => {
          addSearchResult(item);
          count += 1;
        });
        if (count >= 300) break;
      }
    }
    refs.searchStatus.textContent = count ? count + (count === 1 ? ' résultat' : ' résultats') : 'Aucun résultat';
  } catch (err) {
    console.warn(err);
    refs.searchStatus.textContent = 'Échec de la recherche';
  }
}

/* ---------- Définition et traduction ---------- */

function cleanWord(text) {
  const flat = text.split(NL).join(' ').split('’').join(`'`).trim();
  const first = flat.split(' ')[0] || '';
  const parts = first.split(`'`);
  const word = parts[parts.length - 1] || '';
  return Array.from(word).filter((c) => c.toLowerCase() !== c.toUpperCase() || c === '-').join('').toLowerCase();
}

async function renderDefinition(text) {
  const word = cleanWord(text);
  if (!word) {
    refs.lookupBody.replaceChildren(h('p', 'tool-status', 'Sélectionnez un mot'));
    return;
  }
  const lang = settings.lang === 'en' ? 'en' : 'fr';
  const res = await fetch(`https://${lang}.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`);
  let entries = [];
  if (res.ok) {
    const json = await res.json();
    entries = json[lang] || json[Object.keys(json)[0]] || [];
  }
  const nodes = [h('h4', 'tool-title', word)];
  if (!entries.length) nodes.push(h('p', 'tool-status', 'Aucune définition'));
  entries.slice(0, 3).forEach((entry) => {
    nodes.push(h('div', 'tool-group', entry.partOfSpeech || ''));
    const list = h('ol', 'tool-defs');
    (entry.definitions || []).slice(0, 3).forEach((d) => {
      const t = plainText(d.definition);
      if (t) list.appendChild(h('li', null, t));
    });
    nodes.push(list);
  });
  const link = h('a', 'tool-link', 'Wiktionary ↗');
  link.href = `https://${lang}.wiktionary.org/wiki/${encodeURIComponent(word)}`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  nodes.push(link);
  refs.lookupBody.replaceChildren(...nodes);
}

async function renderTranslation(text) {
  const source = settings.lang === 'en' ? 'en' : 'fr';
  const target = refs.lookupTarget.value;
  const excerpt = text.slice(0, 480);
  const pair = encodeURIComponent(source + '|' + target);
  const res = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(excerpt)}&langpair=${pair}`);
  const json = await res.json();
  const out = json && json.responseData ? json.responseData.translatedText : '';
  refs.lookupBody.replaceChildren(
    h('blockquote', 'tool-quote', excerpt),
    h('p', 'tool-translation', plainText(out) || 'Aucune traduction')
  );
}

async function showLookup(kind, text) {
  if (!confirmOnline()) return;
  const isDefine = kind === 'define';
  lookupState = { kind, text };
  refs.lookupTitle.textContent = isDefine ? 'Définition' : 'Traduction';
  refs.lookupTarget.classList.toggle('hidden', isDefine);
  refs.lookup.classList.remove('hidden');
  refs.lookupBody.replaceChildren(h('p', 'tool-status', '…'));
  try {
    if (isDefine) await renderDefinition(text);
    else await renderTranslation(text);
  } catch (err) {
    console.warn(err);
    refs.lookupBody.replaceChildren(h('p', 'tool-status', 'Hors connexion'));
  }
}

/* ---------- API pour reader.js ---------- */

export function attachReaderTools(v, key) {
  buildUi();
  view = v;
  bookKey = key || 'tmp';
  bookTitle = '';
  sectionDocs.clear();
  closeAllPopups();
  clearSearchMarks();
  loadData();
  renderNotes();

  view.addEventListener('draw-annotation', (e) => {
    const { draw, annotation } = e.detail;
    draw(Overlayer.highlight, { color: colorHex(annotation.color) === undefined ? '#facc15' : (annotation.color && annotation.color.startsWith('#') ? annotation.color : colorHex(annotation.color)) });
  });

  view.addEventListener('create-overlay', (e) => {
    const { index } = e.detail;
    data.highlights
      .filter((item) => item.index === index)
      .forEach((item) => view.addAnnotation({ value: item.cfi, color: item.color, note: item.note }).catch(() => {}));
  });

  view.addEventListener('show-annotation', (e) => {
    const { value, index, range } = e.detail;
    const item = data.highlights.find((x) => x.cfi === value);
    if (!item) return;
    const doc = sectionDocs.get(index);
    openEditor(item, doc && range ? viewportRect(doc, range) : null);
  });

  view.addEventListener('link', (e) => {
    try {
      const pending = footnotes.handle(view.book, e);
      if (pending) pending.catch((err) => console.warn(err));
    } catch (err) {
      console.warn(err);
    }
  });

  view.addEventListener('relocate', () => {
    hideToolbar();
    if (searchActive && refs.panelSearch.classList.contains('hidden') && Date.now() > navUntil) {
      clearSearchMarks();
    }
  });
}

export function setReaderToolsTitle(title) {
  bookTitle = title || '';
}

export function onSectionLoad(detail) {
  buildUi();
  const { doc, index } = detail;
  sectionDocs.set(index, doc);
  const showSoon = (delay) => setTimeout(() => showToolbar(doc, index), delay);
  doc.addEventListener('mouseup', () => showSoon(10));
  doc.addEventListener('touchend', () => showSoon(350));
  doc.addEventListener('mousedown', () => {
    hideToolbar();
    closeEditor(true);
    closeFootnote();
  });
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllPopups();
  });
}
