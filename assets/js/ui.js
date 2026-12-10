// --- START OF FILE assets/ui.js ---
import { settings, saveSettings, defaultSettings } from './config.js';
import { stopSpeech } from './tts.js';

let menuTimeout = null;

const PANEL_IDS = ['panelUnified', 'panelSearch', 'panelNotes'];
const UNIFIED_TABS = ['settings', 'toc', 'tts'];

// Callbacks d'interface gérés par l'orchestrateur principal
let uiCallbacks = {};

export function initUiCallbacks(callbacks = {}) {
  uiCallbacks = callbacks;
}

export function isMenuOpen() {
  const header = document.getElementById('readerHeader');
  return header && !header.classList.contains('reader-header-hidden');
}

export function isAnyPanelOpen() {
  return PANEL_IDS.some(id => {
    const p = document.getElementById(id);
    return p && !p.classList.contains('hidden');
  });
}

export function showMenus() {
  const header = document.getElementById('readerHeader');
  const footer = document.getElementById('readerFooter');
  if (header) header.classList.remove('reader-header-hidden');
  if (footer) footer.classList.remove('reader-footer-hidden');
  
  clearTimeout(menuTimeout);
  
  if (!isAnyPanelOpen()) {
    menuTimeout = setTimeout(() => {
      const isMouseOverInterface = (header && header.matches(':hover')) || (footer && footer.matches(':hover'));
      if (isMouseOverInterface) {
        showMenus();
      } else {
        hideMenus();
      }
    }, 6000);
  }
}

export function hideMenus() {
  const header = document.getElementById('readerHeader');
  const footer = document.getElementById('readerFooter');
  if (header) header.classList.add('reader-header-hidden');
  if (footer) footer.classList.add('reader-footer-hidden');
  hideAllPanels();
}

export function toggleMenus() {
  if (isMenuOpen()) {
    hideMenus();
  } else {
    showMenus();
  }
}

export function togglePanel(panelId) {
  PANEL_IDS.forEach(id => {
    const p = document.getElementById(id);
    if (!p) return;
    if (id === panelId) {
      p.classList.toggle('hidden');
    } else {
      p.classList.add('hidden');
    }
  });
  showMenus();
}

export function hideAllPanels() {
  PANEL_IDS.forEach(id => {
    const p = document.getElementById(id);
    if (p) p.classList.add('hidden');
  });
}

// Gérer les onglets du panneau unifié
export function switchUnifiedTab(tabName) {
  if (!UNIFIED_TABS.includes(tabName)) return;
  
  // Mettre à jour les onglets
  document.querySelectorAll('.panel-tab').forEach(tab => {
    tab.classList.toggle('active', tab.getAttribute('data-tab') === tabName);
  });
  
  // Mettre à jour les contenus
  document.querySelectorAll('.tab-content').forEach(content => {
    content.classList.toggle('active', content.id === `tab${tabName.charAt(0).toUpperCase() + tabName.slice(1)}`);
  });
}

export function toggleUiDysMode(active) {
  const badge = document.getElementById('uiModeBadge');
  if (active) {
    document.body.classList.add('ui-dys-mode');
    if (badge) {
      badge.textContent = 'UI Dyslexique';
      badge.style.backgroundColor = 'var(--primary-color)';
      badge.style.color = 'white';
    }
  } else {
    document.body.classList.remove('ui-dys-mode');
    if (badge) {
      badge.textContent = 'UI Standard';
      badge.style.backgroundColor = 'var(--primary-bg-light)';
      badge.style.color = 'var(--primary-color)';
    }
  }
}

export function updateSliderLabels() {
  document.getElementById('fontSizeValue').textContent = settings.fontSize + '%';
  document.getElementById('lineHeightValue').textContent = (settings.lineHeight / 100).toFixed(2);
  document.getElementById('letterSpacingValue').textContent = (settings.letterSpacing / 100).toFixed(2) + 'em';
  document.getElementById('columnWidthValue').textContent = settings.columnWidth + 'ch';
}

export function syncSettingsToUI() {
  saveSettings();
  updateSliderLabels();
  document.getElementById('fontSelect').value = settings.font;
  document.getElementById('fontSize').value = settings.fontSize;
  document.getElementById('lineHeight').value = settings.lineHeight;
  document.getElementById('letterSpacing').value = settings.letterSpacing;
  document.getElementById('columnWidth').value = settings.columnWidth;
  document.getElementById('enableUiDysMode').checked = settings.enableUiDysMode;
  document.getElementById('enableColorize').checked = settings.enableColorize;
  document.getElementById('enableSyllables').checked = settings.enableSyllables;
  document.getElementById('enableDigraphs').checked = settings.enableDigraphs;
  document.getElementById('enableSilent').checked = settings.enableSilent;
  document.getElementById('enableLineFocus').checked = settings.enableLineFocus;
  document.getElementById('enableRuler').checked = settings.enableRuler;
  document.getElementById('enableNavOverlays').checked = settings.enableNavOverlays;
  document.getElementById('modeSelect').value = settings.mode;
  document.getElementById('langSelect').value = settings.lang;
  
  const renderModeLabel = document.getElementById('renderModeLabel');
  if (renderModeLabel) {
    const mode = settings.mode;
    renderModeLabel.textContent = mode === 'hybrid' ? 'Hybride' : mode === 'syllables' ? 'Syllabes' : mode === 'phonemes' ? 'Phonèmes' : 'Standard';
  }
  
  const colorBgInput = document.getElementById('colorBg');
  if (colorBgInput) colorBgInput.value = settings.colorBg || '#ffffff';
  document.getElementById('colorSyl1').value = settings.colorSyl1;
  document.getElementById('colorSyl2').value = settings.colorSyl2;
  document.getElementById('colorDigraph').value = settings.colorDigraph;
  document.getElementById('colorSilent').value = settings.colorSilent;

  if (uiCallbacks.applyAllSettings) uiCallbacks.applyAllSettings();
}

export function initUIElements() {
  document.getElementById('btnBackToLibrary').addEventListener('click', () => {
    if (uiCallbacks.switchView) uiCallbacks.switchView('library');
  });

  // Boutons du header - ouvrent le panneau unifié avec l'onglet correspondant
  document.getElementById('btnToggleSettings').addEventListener('click', () => {
    togglePanel('panelUnified');
    switchUnifiedTab('settings');
  });
  
  document.getElementById('btnToggleToc').addEventListener('click', () => {
    togglePanel('panelUnified');
    switchUnifiedTab('toc');
  });
  
  document.getElementById('btnToggleTts').addEventListener('click', () => {
    togglePanel('panelUnified');
    switchUnifiedTab('tts');
  });

  // Gestion des onglets du panneau unifié
  document.querySelectorAll('.panel-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const tabName = tab.getAttribute('data-tab');
      switchUnifiedTab(tabName);
    });
  });

  document.querySelectorAll('.close-panel-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-close');
      if (target) {
        document.getElementById(target).classList.add('hidden');
        if (uiCallbacks.applyAllSettings) uiCallbacks.applyAllSettings();
        showMenus();
      }
    });
  });

  const headerTrigger = document.getElementById('headerTriggerZone');
  if (headerTrigger) {
    headerTrigger.addEventListener('mouseenter', showMenus);
    headerTrigger.addEventListener('touchstart', showMenus, { passive: true });
  }

  const footerTrigger = document.getElementById('footerTriggerZone');
  if (footerTrigger) {
    footerTrigger.addEventListener('mouseenter', showMenus);
    footerTrigger.addEventListener('touchstart', showMenus, { passive: true });
  }

  const bindInput = (id, key, isCheckbox = false) => {
    const element = document.getElementById(id);
    if (!element) return;
    element.addEventListener(isCheckbox ? 'change' : 'input', (e) => {
      settings[key] = isCheckbox ? e.target.checked : e.target.value;
      if (!isCheckbox && !isNaN(settings[key])) {
        settings[key] = parseInt(settings[key], 10);
      }
      saveSettings();
      updateSliderLabels();
      if (uiCallbacks.applyAllSettings) uiCallbacks.applyAllSettings();
    });
  };

  bindInput('fontSelect', 'font');
  bindInput('themeSelect', 'theme');
  bindInput('fontSize', 'fontSize');
  bindInput('lineHeight', 'lineHeight');
  bindInput('letterSpacing', 'letterSpacing');
  bindInput('columnWidth', 'columnWidth');
  bindInput('enableColorize', 'enableColorize', true);
  bindInput('enableSyllables', 'enableSyllables', true);
  bindInput('enableDigraphs', 'enableDigraphs', true);
  bindInput('enableSilent', 'enableSilent', true);
  bindInput('enableLineFocus', 'enableLineFocus', true);
  bindInput('enableRuler', 'enableRuler', true);
  bindInput('enableNavOverlays', 'enableNavOverlays', true);
  bindInput('langSelect', 'lang');

  const bindColor = (id, key) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', (e) => {
        settings[key] = e.target.value;
        saveSettings();
        if (uiCallbacks.applyAllSettings) uiCallbacks.applyAllSettings();
      });
    }
  };
  bindColor('colorBg', 'colorBg');
  bindColor('colorSyl1', 'colorSyl1');
  bindColor('colorSyl2', 'colorSyl2');
  bindColor('colorDigraph', 'colorDigraph');
  bindColor('colorSilent', 'colorSilent');

  document.getElementById('resetColorsBtn').addEventListener('click', () => {
    settings.colorBg = defaultSettings.colorBg;
    settings.colorSyl1 = defaultSettings.colorSyl1;
    settings.colorSyl2 = defaultSettings.colorSyl2;
    settings.colorDigraph = defaultSettings.colorDigraph;
    settings.colorSilent = defaultSettings.colorSilent;
    syncSettingsToUI();
  });

  document.getElementById('modeSelect').addEventListener('change', (e) => {
    settings.mode = e.target.value;
    saveSettings();
    if (uiCallbacks.applyAllSettings) uiCallbacks.applyAllSettings();
  });

  document.getElementById('enableUiDysMode').addEventListener('change', (e) => {
    settings.enableUiDysMode = e.target.checked;
    saveSettings();
    toggleUiDysMode(settings.enableUiDysMode);
  });

  document.getElementById('presetComfort').addEventListener('click', () => {
    settings.font = 'Atkinson Hyperlegible Next, Atkinson Hyperlegible, sans-serif';
    settings.fontSize = 125; settings.lineHeight = 165; settings.letterSpacing = 2; settings.columnWidth = 72;
    settings.enableColorize = true; settings.enableSyllables = false; settings.enableDigraphs = true;
    settings.enableSilent = true; settings.mode = 'hybrid';
    syncSettingsToUI();
  });
  
  document.getElementById('presetAssist').addEventListener('click', () => {
    settings.font = 'OpenDyslexic, Open-Dyslexic, sans-serif';
    settings.fontSize = 145; settings.lineHeight = 185; settings.letterSpacing = 4; settings.columnWidth = 60;
    settings.enableColorize = true; settings.enableSyllables = true; settings.enableDigraphs = true;
    settings.enableSilent = true; settings.mode = 'hybrid';
    syncSettingsToUI();
  });

  // Échap : fermer d'abord un panneau ouvert, sinon masquer les menus
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Ne pas interférer si un dialog natif est ouvert
    if (document.querySelector('dialog[open]')) return;
    if (isAnyPanelOpen()) {
      hideAllPanels();
    } else if (isMenuOpen()) {
      hideMenus();
    }
  });
}
// --- END OF FILE assets/ui.js ---
