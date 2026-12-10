import { settings } from './config.js';
import { updateBookBookmark } from './db.js';
import { setTtsContext, speakNextBlock, stopSpeech, isSpeaking } from './tts.js';
import { applyAnnotationToDOM } from './linguistics.js';
import { showMenus, toggleMenus } from './ui.js';
import { initLayoutSettings, syncLayoutControls } from './layout-settings.js';
import { attachReaderTools, onSectionLoad, setReaderToolsTitle } from './reader-tools.js';

export let view = null;
let activeDocument = null;
let activeBody = null;
let isBookInitializing = false;
let currentBookId = null;

let readerCallbacks = {};

const KEY_ACTIONS = { ArrowLeft: 'left', ArrowRight: 'right', PageUp: 'prev', PageDown: 'next' };
let keysBound = false;

function setAttr(target, name, value) {
  if (target.getAttribute(name) !== value) target.setAttribute(name, value);
}

function runKeyAction(action) {
  if (!view) return;
  stopSpeech();
  if (action === 'left') view.goLeft();
  else if (action === 'right') view.goRight();
  else if (action === 'prev') view.prev();
  else view.next();
}

function bindGlobalKeys() {
  if (keysBound) return;
  keysBound = true;
  document.addEventListener('keydown', (ev) => {
    const action = KEY_ACTIONS[ev.key];
    if (!action || !view || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (!document.body.classList.contains('view-reader')) return;
    const t = ev.target;
    const tag = t && t.tagName ? t.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    ev.preventDefault();
    runKeyAction(action);
  });
}

bindGlobalKeys();

export function getActiveDoc() {
  return activeDocument;
}

export function getActiveBookId() {
  return currentBookId;
}

export function setReaderCallbacks(callbacks = {}) {
  readerCallbacks = callbacks;
}

export function injectIframeStyles(doc, opts, isIllustrationPage = false) {
  let styleEl = doc.getElementById('dysreader-custom-annotations');
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = 'dysreader-custom-annotations';
    doc.head.appendChild(styleEl);
  }

  const font = opts.font;
  const size = opts.fontSize + '%';
  const height = (opts.lineHeight / 100);
  const spacing = (opts.letterSpacing / 100) + 'em';
  
  let bg, text, silentColor;
  if (opts.theme === 'cream') {
    bg = '#fdf6e3'; text = '#586e75'; silentColor = 'rgba(88,110,117,0.45)';
  } else if (opts.theme === 'soft') {
    bg = '#eef2f7'; text = '#2c3e50'; silentColor = 'rgba(44,62,80,0.45)';
  } else if (opts.theme === 'dark') {
    bg = '#1a1a1a'; text = '#e0e0e0'; silentColor = 'rgba(224,224,224,0.4)';
  } else if (opts.theme === 'kavita') {
    bg = '#F1E4D5'; text = '#111111'; silentColor = 'rgba(17,17,17,0.4)';
  } else {
    bg = '#ffffff'; text = '#111111'; silentColor = 'rgba(17,17,17,0.4)';
  }

  let bodyStyle = isIllustrationPage ? `
    body {
      font-family: ${font} !important; color: ${text} !important; margin: 0 !important; padding: 0 !important;
      width: 100vw !important; height: 100vh !important; display: flex !important; flex-direction: column !important;
      align-items: center !important; justify-content: center !important; overflow: hidden !important;
    }
  ` : `
    body {
      font-family: ${font} !important; font-size: ${size} !important; line-height: ${height} !important;
      letter-spacing: ${spacing} !important; color: ${text} !important; padding: 40px 0 !important;
      max-width: none !important; margin: 0 !important; transition: background-color 0.3s;
    }
  `;

  const alignRule = (opts.textAlign === 'justify' || opts.textAlign === 'left')
    ? `body p:not([align]):not([style*='text-align']), body li, body blockquote, body dd { text-align: ${opts.textAlign} !important; }`
    : '';
  const hyphens = opts.hyphenation === 'auto' ? 'auto' : (opts.hyphenation === 'off' ? 'manual' : '');
  const hyphenRule = hyphens
    ? `body, body * { hyphens: ${hyphens} !important; -webkit-hyphens: ${hyphens} !important; }`
    : '';
  const paragraphRule = opts.paragraphSpacing > 0
    ? `body p { margin-top: 0 !important; margin-bottom: ${opts.paragraphSpacing / 100}em !important; }`
    : '';

  styleEl.innerHTML = `
    body *:not(.tts-reading-block):not(.syl-1):not(.syl-2):not(.silent):not(.digraph) { background-color: transparent !important; color: inherit !important; }
    .tts-reading-block { background-color: #fef08a !important; color: #000000 !important; border-radius: 4px; padding: 2px 4px; }
    ${bodyStyle}
    body p, body li, body blockquote, body dd, body div { line-height: ${height} !important; }
    ${alignRule}
    ${hyphenRule}
    ${paragraphRule}
    .syl-1 { color: ${opts.colorSyl1} !important; font-weight: 500; }
    .syl-2 { color: ${opts.colorSyl2} !important; font-weight: 500; }
    .digraph { text-decoration: underline; text-decoration-color: ${opts.colorDigraph}; text-decoration-thickness: 2px; }
    .silent { color: ${opts.colorSilent || silentColor} !important; opacity: 0.6; }
    ${opts.enableLineFocus ? `
      p:hover, li:hover { background-color: rgba(128, 128, 128, 0.08); border-left: 4px solid ${opts.colorSyl1}; padding-left: 8px; transition: all 0.15s ease; }
      h1:hover, h2:hover, h3:hover { background-color: rgba(128, 128, 128, 0.08); border-radius: 4px; transition: all 0.15s ease; }
    ` : ''}
    @media print { body, body * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } }
  `;
}

function updateLocationInfo(detail) {
  const locationInfo = document.getElementById('locationInfo');
  if (!locationInfo) return;

  try {
    let sectionIndex = null;
    if (detail && detail.index !== undefined) {
      sectionIndex = detail.index + 1;
    } else if (view?.sectionIndex !== undefined && view.sectionIndex !== null) {
      sectionIndex = view.sectionIndex + 1;
    } else if (view?.renderer?.state?.index !== undefined) {
      sectionIndex = view.renderer.state.index + 1;
    }

    let progressPercent = 0;
    const rawFraction = detail?.fraction ?? view?.renderer?.state?.fraction ?? view?.renderer?.fraction;
    if (rawFraction !== undefined && rawFraction !== null) {
      progressPercent = Math.round(rawFraction * 100);
    }

    // Mettre à jour la barre de progression
    const progressFill = document.getElementById('progressFill');
    const progressHandle = document.getElementById('progressHandle');
    if (progressFill && progressHandle && rawFraction !== undefined && rawFraction !== null) {
      const percent = Math.round(rawFraction * 100);
      progressFill.style.width = percent + '%';
      progressHandle.style.left = percent + '%';
    }

    const r = view?.renderer;
    const currentPage = detail?.page ?? r?.page ?? r?.state?.page ?? r?.state?.currentPage;
    const totalPages = detail?.pages ?? r?.pages ?? r?.state?.pages ?? r?.state?.totalPages;

    let globalPageStr = '';
    if (currentPage !== undefined && totalPages !== undefined && totalPages > 0 && rawFraction !== undefined && rawFraction !== null) {
      const totalSections = view?.book?.sections?.length || 1;
      const globalTotalPages = Math.round(totalPages * totalSections);
      let globalCurrentPage = Math.round(rawFraction * globalTotalPages);
      
      if (globalCurrentPage < 1) globalCurrentPage = 1;
      if (rawFraction >= 0.99) globalCurrentPage = globalTotalPages;
      if (globalCurrentPage > globalTotalPages) globalCurrentPage = globalTotalPages;

      globalPageStr = `Page ${globalCurrentPage} sur ${globalTotalPages}`;
    }

    let chapterPageStr = '';
    if (currentPage !== undefined && totalPages !== undefined && totalPages > 0) {
      chapterPageStr = `Ch. p. ${currentPage}/${totalPages}`;
    }

    let displayParts = [];
    if (globalPageStr) {
      displayParts.push(`${globalPageStr} (${progressPercent}%)`);
    } else if (progressPercent) {
      displayParts.push(`Avancement : ${progressPercent}%`);
    }

    if (sectionIndex !== null) displayParts.push(`Chapitre ${sectionIndex}`);
    if (chapterPageStr) displayParts.push(chapterPageStr);

    locationInfo.textContent = displayParts.length > 0 ? displayParts.join(' • ') : '-';

  } catch (err) {
    console.warn(err);
    locationInfo.textContent = '-';
  }
}

export function linkRulerToIframe() {
  if (!activeDocument) return;
  const ruler = document.getElementById('readingRuler');
  if (!ruler) return;
  const iframe = activeDocument.defaultView.frameElement;
  if (!iframe) return;

  activeDocument.addEventListener('mousemove', (e) => {
    if (!settings.enableRuler || !ruler) return;
    const rect = iframe.getBoundingClientRect();
    const targetY = rect.top + e.clientY - 15;
    ruler.style.top = `${targetY}px`;
  });
}

export function applyAllSettings() {
  syncLayoutControls();
  if (!view) return;

  document.documentElement.style.setProperty('--column-width-css', `${settings.columnWidth}ch`);

  const flow = settings.mode === 'scrolled' ? 'scrolled' : 'paginated';
  const maxInlineSizeValue = String(settings.columnWidth * 10) + 'px';
  const isMobile = window.innerWidth <= 600;
  const verticalMargin = isMobile ? Math.min(settings.verticalMargin, 20) : settings.verticalMargin;
  const marginValue = verticalMargin + 'px';
  const gapValue = settings.sideMargin + '%';

  // Le paginateur Foliate (view.renderer) lit ces attributs, pas l'élément foliate-view.
  for (const target of [view, view.renderer]) {
    if (!target) continue;
    setAttr(target, 'flow', flow);
    setAttr(target, 'max-inline-size', maxInlineSizeValue);
    setAttr(target, 'max-column-count', '1');
    setAttr(target, 'gap', gapValue);
    setAttr(target, 'margin', marginValue);
  }

  const leftOverlay = document.getElementById('navOverlayLeft');
  const rightOverlay = document.getElementById('navOverlayRight');
  if (leftOverlay && rightOverlay) {
    if (settings.enableNavOverlays) {
      leftOverlay.classList.remove('no-hover');
      rightOverlay.classList.remove('no-hover');
    } else {
      leftOverlay.classList.add('no-hover');
      rightOverlay.classList.add('no-hover');
    }
  }

  let bg, text;
  if (settings.theme === 'cream') {
    bg = '#fdf6e3'; text = '#586e75';
  } else if (settings.theme === 'soft') {
    bg = '#eef2f7'; text = '#2c3e50';
  } else if (settings.theme === 'dark') {
    bg = '#1a1a1a'; text = '#e0e0e0';
  } else if (settings.theme === 'kavita') {
    bg = '#F1E4D5'; text = '#111111';
  } else {
    bg = '#ffffff'; text = '#111111';
  }

  if (document.body.classList.contains('view-reader')) {
    document.documentElement.style.setProperty('--bg-color', bg);
    document.body.style.backgroundColor = bg;
  } else {
    document.documentElement.style.removeProperty('--bg-color');
    document.body.style.backgroundColor = '';
  }

  const shell = document.querySelector('.viewer-shell');
  if (shell) shell.style.backgroundColor = bg;
  view.style.backgroundColor = bg;

  if (activeDocument && activeBody) {
    activeBody.style.color = text;
    activeBody.style.fontFamily = settings.font;
    activeBody.style.fontSize = `${settings.fontSize}%`;
    activeBody.style.lineHeight = settings.lineHeight / 100;
    activeBody.style.letterSpacing = `${settings.letterSpacing / 100}em`;
    
    injectIframeStyles(activeDocument, settings, false);
    
    applyAnnotationToDOM(activeBody, settings);
  }
}

initLayoutSettings(() => applyAllSettings());

export function resetReaderState() {
  if (view) view.remove();
  view = null;
  activeDocument = null;
  activeBody = null;
  document.getElementById('viewer').innerHTML = '';
  document.getElementById('readerBookTitle').textContent = '';
  currentBookId = null;
}

export function handleBookNav(direction) {
  if (!view) return;
  stopSpeech();
  if (direction === 'prev') view.prev();
  if (direction === 'next') view.next();
}

export async function loadBookFromArrayBuffer(arrayBuffer, filename, savedPosition = null, bookId = null) {
  const viewerShell = document.querySelector('.viewer-shell');
  stopSpeech();

  const oldViewer = document.getElementById('viewer');
  if (oldViewer) oldViewer.remove();

  view = document.createElement('foliate-view');
  view.id = 'viewer';
  view.className = 'viewer';
  
  view.setAttribute('flow', settings.mode === 'scrolled' ? 'scrolled' : 'paginated');
  view.setAttribute('max-inline-size', `${settings.columnWidth * 10}px`);
  view.setAttribute('max-column-count', '1');
  view.setAttribute('gap', `${settings.sideMargin}%`);
  const isMobile = window.innerWidth <= 600;
  view.setAttribute('margin', (isMobile ? Math.min(settings.verticalMargin, 20) : settings.verticalMargin) + 'px');

  viewerShell.appendChild(view);
  attachReaderTools(view, bookId || filename);

  function handleViewerClick(ev) {
    const selection = document.getSelection();
    if (selection && selection.toString().trim().length > 0) return;
    const iframeSelection = activeDocument?.getSelection();
    if (iframeSelection && iframeSelection.toString().trim().length > 0) return;
    if (ev.target.closest('a')) return;

    if (readerCallbacks.isMenuOpen && readerCallbacks.isMenuOpen()) {
      if (readerCallbacks.hideMenus) readerCallbacks.hideMenus();
      applyAllSettings();
      return;
    }
    toggleMenus();
  }

  view.addEventListener('click', handleViewerClick);

  const leftOverlay = document.getElementById('navOverlayLeft');
  if (leftOverlay) {
    leftOverlay.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (readerCallbacks.isMenuOpen && readerCallbacks.isMenuOpen()) {
        if (readerCallbacks.hideMenus) readerCallbacks.hideMenus();
        applyAllSettings();
        return;
      }
      stopSpeech();
      view.prev();
    });
  }

  const rightOverlay = document.getElementById('navOverlayRight');
  if (rightOverlay) {
    rightOverlay.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (readerCallbacks.isMenuOpen && readerCallbacks.isMenuOpen()) {
        if (readerCallbacks.hideMenus) readerCallbacks.hideMenus();
        applyAllSettings();
        return;
      }
      stopSpeech();
      view.next();
    });
  }

  view.addEventListener('load', (e) => {
    activeDocument = e.detail.doc;
    activeBody = activeDocument.body;

    setTtsContext(view, activeDocument);
    applyAllSettings();
    onSectionLoad(e.detail);

    activeDocument.addEventListener('click', handleViewerClick);
    activeDocument.addEventListener('keydown', (ev) => {
      const action = KEY_ACTIONS[ev.key];
      if (!action || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      ev.preventDefault();
      runKeyAction(action);
    });

    linkRulerToIframe();

    if (isSpeaking) {
      setTimeout(() => { if (isSpeaking) speakNextBlock(); }, 250);
    }
  });

  view.addEventListener('relocate', (e) => {
    updateLocationInfo(e.detail);
    if (currentBookId && !isBookInitializing) {
      const cfi = e.detail.cfi || e.detail.location || e.detail.range;
      if (cfi) updateBookBookmark(currentBookId, cfi);
    }
  });

  if (readerCallbacks.switchView) readerCallbacks.switchView('reader');

  try {
    const file = new File([arrayBuffer], filename, { type: 'application/epub+zip' });
    isBookInitializing = true;
    currentBookId = bookId;
    
    await view.open(file);
    applyAllSettings();

    if (savedPosition) {
      setTimeout(async () => {
        try { await view.goTo(savedPosition); } catch (err) {}
      }, 150);
    } else {
      await view.next();
    }

    setTimeout(() => { isBookInitializing = false; }, 400);

    const toc = view.book.toc;
    const tocContainer = document.getElementById('toc');
    if (tocContainer) {
      tocContainer.innerHTML = '';
      if (toc) {
        toc.forEach(chapter => {
          const btn = document.createElement('button');
          btn.className = 'toc-item';
          btn.textContent = chapter.label.trim();
          btn.type = 'button';
          btn.addEventListener('click', () => {
            stopSpeech();
            view.goTo(chapter.href);
            if (readerCallbacks.hideAllPanels) readerCallbacks.hideAllPanels();
          });
          tocContainer.appendChild(btn);
        });
      }
    }

    const bookTitle = view.book.metadata.title || filename;
    document.getElementById('readerBookTitle').textContent = bookTitle;
    setReaderToolsTitle(typeof bookTitle === 'string' ? bookTitle : filename);

  } catch (err) {
    console.error('Échec Foliate-JS', err);
  }
}
