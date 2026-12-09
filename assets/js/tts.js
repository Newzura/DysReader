/**
 * tts.js — Lecture vocale : Phonon 40m (local, Gradium) + repli sur la voix système.
 *
 * Moteur : tts-engine.js (phonon-tts, WASM, Web Worker). Les segments suivants sont
 * synthétisés pendant que le segment courant est joué, pour éviter les blancs.
 */

import { settings } from './config.js';
import { getTTSEngine, PHONON_VOICES, oppositeVoice } from './tts-engine.js';

export let ttsElements = [];
export let currentTtsIndex = 0;
export let isSpeaking = false;
export let ttsSegments = [];
export let currentSegmentIndex = 0;
export let currentAudioSource = null;
let audioContext = null;
let currentSourceNode = null;

let viewInstance = null;
let activeDocumentInstance = null;

let speakToken = 0;
const prefetch = new Map();
const ttsEngine = getTTSEngine();

const CLS_OK = 'tts-status text-green-400 font-semibold text-xs mt-2 text-center';
const CLS_WARN = 'tts-status text-amber-400 font-semibold text-xs mt-2 text-center';
const CLS_ERR = 'tts-status text-red-400 font-semibold text-xs mt-2 text-center';
const CLS_MUTED = 'tts-status text-muted text-xs mt-2 text-center';

function setStatus(text, cls = CLS_MUTED) {
  const el = document.getElementById('ttsStatus');
  if (!el) return;
  el.textContent = text;
  el.className = cls;
}

const ttsLang = () => (settings.lang === 'en' ? 'en' : 'fr');

export function setTtsContext(view, doc) {
  viewInstance = view;
  activeDocumentInstance = doc;
}

export function setIsSpeaking(value) {
  isSpeaking = value;
}

export function resetTtsIndexes() {
  currentTtsIndex = 0;
  currentSegmentIndex = 0;
  ttsSegments = [];
}

// ──────────────────────────────────────────────────────────────
// Normalisation du texte (les nombres, dates et symboles sont lus par le moteur selon la langue)
// ──────────────────────────────────────────────────────────────

export function normaliserTextePourTTS(text, lang) {
  let t = text;
  t = t.replace(/[\u2018\u2019\u02BC`\u00B4]/g, "'");
  t = t.replace(/\u00ad/g, '');
  t = t.replace(/\xa0/g, ' ');

  if (lang === 'fr') {
    t = t.replace(/\bM\./g, 'Monsieur')
         .replace(/\bMme\b/g, 'Madame')
         .replace(/\bDr\b/g, 'Docteur')
         .replace(/\betc\./g, 'et cetera');
  } else {
    t = t.replace(/\bMr\./g, 'Mister')
         .replace(/\bMrs\./g, 'Mistress')
         .replace(/\bDr\./g, 'Doctor')
         .replace(/\betc\./g, 'et cetera');
  }
  return t.trim();
}

// ──────────────────────────────────────────────────────────────
// Segmentation du texte avec pauses
// ──────────────────────────────────────────────────────────────

function segmenterTexteAvecPauses(text) {
  const segments = [];
  if (!text) return segments;

  const parts = text.split(/(—\s*[^—«»"]+|«[^»]+»|"[^"]+")/g);
  parts.forEach(part => {
    const trimmedPart = part.trim();
    if (!trimmedPart) return;

    const isDialogue = trimmedPart.startsWith('—') || trimmedPart.startsWith('«') || trimmedPart.startsWith('"');
    const isMainSpeaking = isDialogue && /dis-je|répondis-je|demandai-je|s'exclamai-je/i.test(text);
    const speaker = isMainSpeaking || !isDialogue ? 'main' : 'secondary';

    const subParts = trimmedPart.split(/([,;:!?.]|—)/g);
    let currentText = '';

    subParts.forEach(sub => {
      if (!sub) return;
      currentText += sub;
      const symbol = sub.trim();
      if ([',', ';', ':', '!', '?', '.', '—'].includes(symbol)) {
        let pauseDuration = 250;
        if (symbol === '.' || symbol === '?' || symbol === '!') pauseDuration = 500;
        else if (symbol === ';' || symbol === ':') pauseDuration = 300;
        else if (symbol === '—') pauseDuration = 350;
        segments.push({ text: currentText.trim(), speaker, pause: pauseDuration });
        currentText = '';
      }
    });
    if (currentText.trim()) {
      segments.push({ text: currentText.trim(), speaker, pause: 150 });
    }
  });
  return segments.filter(s => s.text.length > 0);
}

// ──────────────────────────────────────────────────────────────
// Lecture audio (Web Audio API)
// ──────────────────────────────────────────────────────────────

function getAudioContext() {
  if (!audioContext || audioContext.state === 'closed') {
    audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
  }
  if (audioContext.state === 'suspended') audioContext.resume();
  return audioContext;
}

function stopCurrentSource() {
  if (currentSourceNode) {
    try { currentSourceNode.stop(); } catch (e) { /* ignore */ }
    currentSourceNode = null;
  }
}

// rate : la vitesse est appliquée à la lecture (le timbre change légèrement hors de 1.0x)
function playAudioBuffer(pcm, rate = 1) {
  return new Promise((resolve) => {
    if (!pcm || pcm.length === 0) { resolve(); return; }
    const ctx = getAudioContext();
    stopCurrentSource();

    const buffer = ctx.createBuffer(1, pcm.length, ttsEngine.sampleRate);
    buffer.getChannelData(0).set(pcm);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.connect(ctx.destination);
    source.onended = () => {
      if (currentSourceNode === source) currentSourceNode = null;
      resolve();
    };
    currentSourceNode = source;
    source.start();
  });
}

// ──────────────────────────────────────────────────────────────
// Init TTS — voix, chargement du modèle, interface
// ──────────────────────────────────────────────────────────────

export function initTTS() {
  function fillGroup(select, label, includeAuto, previous) {
    select.innerHTML = includeAuto ? '<option value="auto" selected>Opposé automatique 👤</option>' : '';
    const lang = ttsLang();

    const group = document.createElement('optgroup');
    group.label = '🧠 Phonon 40m (Local HD)';
    PHONON_VOICES[lang].forEach(v => {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = `🎙 ${v.label}`;
      group.appendChild(opt);
    });
    select.appendChild(group);

    if (window.speechSynthesis) {
      const sys = window.speechSynthesis.getVoices().filter(v => v.lang.startsWith(lang));
      if (sys.length > 0) {
        const sysGroup = document.createElement('optgroup');
        sysGroup.label = '🔊 Voix Système (Fallback)';
        sys.forEach(v => {
          const opt = document.createElement('option');
          opt.value = `sys_${v.name}`;
          opt.textContent = v.name.replace('Apple ', '');
          sysGroup.appendChild(opt);
        });
        select.appendChild(sysGroup);
      }
    }

    const valid = [...select.options].some(o => o.value === previous);
    select.value = valid ? previous : (includeAuto ? 'auto' : PHONON_VOICES[lang][0].id);
  }

  function populateVoices() {
    const voiceSelect = document.getElementById('ttsVoice');
    const dialogueSelect = document.getElementById('ttsVoiceDialogue');
    if (!voiceSelect || !dialogueSelect) return;
    fillGroup(voiceSelect, 'narrateur', false, voiceSelect.value);
    fillGroup(dialogueSelect, 'dialogues', true, dialogueSelect.value);
  }

  populateVoices();
  if (window.speechSynthesis) window.speechSynthesis.onvoiceschanged = populateVoices;
  const langSelect = document.getElementById('langSelect');
  if (langSelect) langSelect.addEventListener('change', () => setTimeout(populateVoices, 0));

  const statusEl = document.getElementById('ttsStatus');
  const downloadBtn = document.getElementById('ttsDownloadBtn');
  const downloadProgress = document.getElementById('ttsDownloadProgress');
  const progressBar = document.getElementById('ttsProgressBar');
  const downloadStatus = document.getElementById('ttsDownloadStatus');

  if (statusEl) {
    statusEl.textContent = 'Moteur Phonon 40m inactif (se charge à la première lecture).';
    if (!document.getElementById('ttsAttribution')) {
      statusEl.insertAdjacentHTML('afterend',
        "<div id='ttsAttribution' class='text-muted text-xs mt-2 text-center'>Voix : Phonon 40m par Gradium (CC BY-NC 4.0)</div>");
    }
  }
  if (downloadBtn) downloadBtn.textContent = '⬇ Précharger la voix (≈ 75 Mo)';

  // Progression affichée aussi quand le modèle se charge à la première lecture
  ttsEngine.setProgressHandler((pct) => {
    if (pct < 100) setStatus(`⏳ Chargement de la voix Phonon… ${pct}%`, CLS_WARN);
  });

  if (downloadBtn) {
    downloadBtn.addEventListener('click', async () => {
      downloadBtn.disabled = true;
      downloadBtn.textContent = '⏳ Chargement en cours...';
      downloadProgress.classList.remove('hidden');
      progressBar.style.width = '0%';
      downloadStatus.textContent = 'Initialisation...';

      try {
        await ttsEngine.loadModels((progress) => {
          progressBar.style.width = progress + '%';
          downloadStatus.textContent = `Chargement: ${Math.round(progress)}%`;
        }, ttsLang());
        downloadBtn.textContent = '✅ Voix chargée';
        downloadBtn.classList.remove('btn-primary');
        downloadBtn.classList.add('btn-success');
        setStatus('✅ Moteur Phonon 40m prêt (Local HD)', CLS_OK);
      } catch (err) {
        console.error('[TTS] Chargement impossible :', err);
        downloadBtn.textContent = '⬇ Réessayer le chargement';
        downloadBtn.disabled = false;
        setStatus('⚠️ Erreur de chargement : ' + (err && err.message ? err.message : err), CLS_ERR);
      }
      downloadProgress.classList.add('hidden');
    });
  }

  const ttsPlayBtn = document.getElementById('ttsPlay');
  if (ttsPlayBtn) {
    ttsPlayBtn.disabled = false;
    ttsPlayBtn.style.opacity = '1';
    ttsPlayBtn.style.cursor = 'pointer';
  }

  document.getElementById('ttsPlay').addEventListener('click', startSpeech);
  document.getElementById('ttsStop').addEventListener('click', stopSpeech);

  const restartIfSpeaking = () => { if (isSpeaking) { stopSpeech(); startSpeech(); } };

  const rateEl = document.getElementById('ttsRate');
  if (rateEl) {
    rateEl.addEventListener('input', (e) => {
      document.getElementById('ttsRateValue').textContent = (e.target.value / 10).toFixed(1) + 'x';
      restartIfSpeaking();
    });
  }
  const voiceSelect = document.getElementById('ttsVoice');
  if (voiceSelect) voiceSelect.addEventListener('change', restartIfSpeaking);
  const dialogueSelect = document.getElementById('ttsVoiceDialogue');
  if (dialogueSelect) dialogueSelect.addEventListener('change', restartIfSpeaking);
}

// ──────────────────────────────────────────────────────────────
// Visibilité des éléments
// ──────────────────────────────────────────────────────────────

function isElementVisible(el) {
  if (!el || !activeDocumentInstance) return false;
  const rect = el.getBoundingClientRect();
  const iframe = activeDocumentInstance.defaultView.frameElement;
  if (!iframe) return false;

  const viewportHeight = iframe.clientHeight || window.innerHeight;
  const isScrollMode = settings.mode === 'scrolled';

  if (isScrollMode) {
    return rect.top >= 0 && rect.top < viewportHeight - 10;
  }
  const viewportWidth = iframe.clientWidth || window.innerWidth;
  return rect.left >= -10 && rect.left < viewportWidth - 10;
}

function scanVisibleTtsElements() {
  if (!activeDocumentInstance) return [];
  const allElements = Array.from(activeDocumentInstance.querySelectorAll('p, li, h1, h2, h3'))
    .filter(el => el.textContent.trim().length > 0);
  return allElements.filter(isElementVisible);
}

// ──────────────────────────────────────────────────────────────
// Démarrer / arrêter la lecture
// ──────────────────────────────────────────────────────────────

export function startSpeech() {
  if (!viewInstance || !activeDocumentInstance) return;
  stopSpeech();

  ttsElements = scanVisibleTtsElements();
  if (ttsElements.length === 0) {
    viewInstance.next();
    return;
  }

  currentTtsIndex = 0;
  let bestTop = Infinity;
  ttsElements.forEach((el, idx) => {
    const rect = el.getBoundingClientRect();
    if (settings.mode === 'scrolled') {
      if (rect.top >= 0 && rect.top < bestTop) {
        bestTop = rect.top;
        currentTtsIndex = idx;
      }
    }
  });

  isSpeaking = true;
  speakNextBlock();
}

export async function speakNextBlock() {
  if (!isSpeaking) return;

  if (currentTtsIndex >= ttsElements.length) {
    if (viewInstance) viewInstance.next();
    else stopSpeech();
    return;
  }

  const activeElement = ttsElements[currentTtsIndex];
  const textToReadRaw = activeElement.textContent.trim();

  if (!textToReadRaw) {
    currentTtsIndex++;
    speakNextBlock();
    return;
  }

  const isScrollMode = settings.mode === 'scrolled';
  if (!isScrollMode && !isElementVisible(activeElement)) {
    if (viewInstance) {
      viewInstance.next();
      setTimeout(() => { if (isSpeaking) speakNextBlock(); }, 350);
    } else {
      stopSpeech();
    }
    return;
  }

  ttsElements.forEach(el => el.classList.remove('tts-reading-block'));
  activeElement.classList.add('tts-reading-block');
  if (isScrollMode) activeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });

  const stats = ttsEngine.getStats();
  if (stats.useSystemFallback) setStatus('🔊 Lecture (Voix système)', CLS_WARN);
  else setStatus(`🧠 Lecture (Phonon 40m | cache : ${stats.cacheSize} segments)`, CLS_OK);

  prefetch.clear();
  ttsSegments = segmenterTexteAvecPauses(textToReadRaw);
  currentSegmentIndex = 0;

  speakCurrentSegment();
}

// ──────────────────────────────────────────────────────────────
// Segment courant
// ──────────────────────────────────────────────────────────────

function cleanSegment(seg) {
  return normaliserTextePourTTS(seg.text, ttsLang());
}

function voiceForSegment(seg, lang) {
  const narrator = document.getElementById('ttsVoice')?.value || PHONON_VOICES[lang][0].id;
  if (seg.speaker !== 'secondary') return narrator;
  const dialogue = document.getElementById('ttsVoiceDialogue')?.value || 'auto';
  if (dialogue === 'auto') return narrator.startsWith('sys_') ? narrator : oppositeVoice(lang, narrator);
  return dialogue;
}

function prefetchKey(index, voiceId, lang) {
  return `${speakToken}|${index}|${voiceId}|${lang}`;
}

function prefetchSegment(index, lang) {
  if (index >= ttsSegments.length) return;
  const seg = ttsSegments[index];
  const text = cleanSegment(seg);
  if (!text) return;
  const voiceId = voiceForSegment(seg, lang);
  if (voiceId.startsWith('sys_')) return;
  const key = prefetchKey(index, voiceId, lang);
  if (prefetch.has(key)) return;
  prefetch.set(key, ttsEngine.synthesize(text, voiceId, lang).catch(() => null));
}

async function speakCurrentSegment() {
  if (!isSpeaking) return;

  if (currentSegmentIndex >= ttsSegments.length) {
    currentTtsIndex++;
    speakNextBlock();
    return;
  }

  const seg = ttsSegments[currentSegmentIndex];
  const text = cleanSegment(seg);
  if (!text) {
    currentSegmentIndex++;
    speakCurrentSegment();
    return;
  }

  const speed = (document.getElementById('ttsRate')?.value || '10') / 10;
  const lang = ttsLang();
  const voiceId = voiceForSegment(seg, lang);

  if (voiceId.startsWith('sys_') || ttsEngine.getStats().useSystemFallback) {
    speakWithSystem(text, seg, speed, voiceId);
    return;
  }
  await speakWithPhonon(text, seg, speed, voiceId, lang);
}

async function speakWithPhonon(text, seg, speed, voiceId, lang) {
  const token = speakToken;
  const index = currentSegmentIndex;
  const alive = () => isSpeaking && token === speakToken;

  let pcm;
  try {
    const key = prefetchKey(index, voiceId, lang);
    const pending = prefetch.get(key) || ttsEngine.synthesize(text, voiceId, lang);
    prefetch.delete(key);
    // Les segments suivants se génèrent pendant que celui-ci est généré puis lu
    prefetchSegment(index + 1, lang);
    prefetchSegment(index + 2, lang);
    pcm = await pending;
    if (!alive()) return;
    if (!pcm) pcm = await ttsEngine.synthesize(text, voiceId, lang);
  } catch (error) {
    if (!alive()) return;
    ttsEngine.handleCrash(error, lang);
    speakWithSystem(text, seg, speed, voiceId);
    return;
  }
  if (!alive() || !pcm) return;

  setStatus(`🧠 Lecture (Phonon 40m | cache : ${ttsEngine.getStats().cacheSize} segments)`, CLS_OK);
  await playAudioBuffer(pcm, speed);
  if (!alive()) return;

  currentSegmentIndex++;
  setTimeout(() => { if (alive()) speakCurrentSegment(); }, seg.pause || 200);
}

// ── Repli : voix système ──
function speakWithSystem(text, seg, speed, voiceId) {
  const lang = ttsLang();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = speed;
  utterance.lang = lang === 'en' ? 'en-US' : 'fr-FR';

  if (voiceId && voiceId.startsWith('sys_')) {
    const match = window.speechSynthesis.getVoices().find(v => v.name === voiceId.slice(4));
    if (match) utterance.voice = match;
  }

  const token = speakToken;
  utterance.onend = () => {
    currentAudioSource = null;
    if (isSpeaking && token === speakToken) {
      currentSegmentIndex++;
      setTimeout(() => { if (isSpeaking && token === speakToken) speakCurrentSegment(); }, seg.pause || 200);
    }
  };
  utterance.onerror = (err) => {
    console.error('Speech Synthesis Error:', err);
    stopSpeech();
  };

  currentAudioSource = utterance;
  window.speechSynthesis.speak(utterance);
}

// ──────────────────────────────────────────────────────────────
// Arrêt
// ──────────────────────────────────────────────────────────────

export function stopSpeech() {
  speakToken++;
  prefetch.clear();
  ttsEngine.stop();

  stopCurrentSource();
  if (audioContext && audioContext.state !== 'closed') {
    try { audioContext.close(); } catch (e) { /* ignore */ }
    audioContext = null;
  }

  currentAudioSource = null;
  if (window.speechSynthesis) window.speechSynthesis.cancel();

  isSpeaking = false;
  ttsElements.forEach(el => el.classList.remove('tts-reading-block'));

  const playBtn = document.getElementById('ttsPlay');
  if (playBtn) playBtn.textContent = '▶ Lire';
  setStatus('⏹ Lecture arrêtée', CLS_MUTED);
}
