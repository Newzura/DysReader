// Configuration globale par défaut des aides visuelles
export const defaultSettings = {
  font: "Atkinson Hyperlegible Next, Atkinson Hyperlegible, sans-serif",
  theme: "paper",
  fontSize: 120,
  lineHeight: 165,
  letterSpacing: 2,
  columnWidth: 72,
  sideMargin: 6,
  verticalMargin: 20,
  textAlign: "default",
  hyphenation: "default",
  paragraphSpacing: 0,
  enableUiDysMode: false,
  enableColorize: true,
  enableSyllables: true,
  enableDigraphs: true,
  enableSilent: true,
  enableLineFocus: false,
  enableRuler: false,
  enableNavOverlays: true,
  mode: "hybrid",
  lang: "fr",
  colorBg: "#ffffff",
  colorSyl1: "#2563eb",
  colorSyl2: "#dc2626",
  colorDigraph: "#16a34a",
  colorSilent: "#94a3b8"
};

// Variable réactive contenant l'état des réglages actifs
export let settings = { ...defaultSettings };

export function loadSettings() {
  try {
    const stored = localStorage.getItem('dysreader_settings');
    if (stored) {
      settings = { ...defaultSettings, ...JSON.parse(stored) };
    }
  } catch (e) {
    console.warn("localStorage bloqué ou inaccessible, utilisation des réglages par défaut.", e);
  }
}

export function saveSettings() {
  try {
    localStorage.setItem('dysreader_settings', JSON.stringify(settings));
  } catch (e) {
    console.warn("Échec de la sauvegarde des préférences.", e);
  }
}
