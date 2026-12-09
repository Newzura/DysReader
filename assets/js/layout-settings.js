import { settings, saveSettings, defaultSettings } from './config.js';

const SLIDERS = [
  { id: 'sideMargin', key: 'sideMargin', label: 'Marges latérales', min: 0, max: 20, step: 1, format: (v) => v + ' %' },
  { id: 'verticalMargin', key: 'verticalMargin', label: 'Marges haut et bas', min: 0, max: 120, step: 5, format: (v) => v + ' px' },
  { id: 'paragraphSpacing', key: 'paragraphSpacing', label: 'Espace entre paragraphes', min: 0, max: 200, step: 10, format: (v) => (v / 100).toFixed(1) + ' em' },
];

const SELECTS = [
  {
    id: 'textAlign', key: 'textAlign', label: 'Alignement',
    options: [['default', 'Selon le livre'], ['left', 'À gauche'], ['justify', 'Justifié']],
  },
  {
    id: 'hyphenation', key: 'hyphenation', label: 'Césure des mots',
    options: [['default', 'Selon le livre'], ['auto', 'Automatique'], ['off', 'Désactivée']],
  },
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function valueOf(key) {
  const v = settings[key];
  return v === undefined || v === null ? defaultSettings[key] : v;
}

function buildSection(onChange) {
  const section = el('details', 'panel-section');
  section.open = true;
  section.appendChild(el('summary', null, 'Mise en page'));
  const body = el('div', 'section-body');

  SLIDERS.forEach((def) => {
    const control = el('div', 'control');
    const label = el('label', null, def.label + ' ');
    label.htmlFor = def.id;
    const out = el('span');
    out.id = def.id + 'Value';
    label.appendChild(out);
    const input = el('input');
    input.type = 'range';
    input.id = def.id;
    input.min = String(def.min);
    input.max = String(def.max);
    input.step = String(def.step);
    input.addEventListener('input', () => {
      settings[def.key] = parseInt(input.value, 10);
      saveSettings();
      out.textContent = def.format(settings[def.key]);
      onChange();
    });
    control.append(label, input);
    body.appendChild(control);
  });

  SELECTS.forEach((def) => {
    const control = el('div', 'control');
    const label = el('label', null, def.label);
    label.htmlFor = def.id;
    const select = el('select');
    select.id = def.id;
    def.options.forEach(([value, text]) => {
      const option = el('option', null, text);
      option.value = value;
      select.appendChild(option);
    });
    select.addEventListener('change', () => {
      settings[def.key] = select.value;
      saveSettings();
      onChange();
    });
    control.append(label, select);
    body.appendChild(control);
  });

  section.appendChild(body);
  return section;
}

export function syncLayoutControls() {
  SLIDERS.forEach((def) => {
    const input = document.getElementById(def.id);
    if (!input) return;
    const value = valueOf(def.key);
    input.value = String(value);
    const out = document.getElementById(def.id + 'Value');
    if (out) out.textContent = def.format(Number(value));
  });
  SELECTS.forEach((def) => {
    const select = document.getElementById(def.id);
    if (select) select.value = String(valueOf(def.key));
  });
}

export function initLayoutSettings(onChange) {
  if (document.getElementById('sideMargin')) return;
  const panelBody = document.querySelector('#panelSettings .panel-body');
  if (!panelBody) return;
  const section = buildSection(onChange);
  const first = panelBody.querySelector('details.panel-section');
  if (first) first.after(section);
  else panelBody.appendChild(section);
  syncLayoutControls();
}
