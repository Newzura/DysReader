/**
 * tts.js — Integration TTS Supertonic 3 + Fallback systeme
 * 
 * Backend: tts-engine.js (Supertonic 3 via ONNX Runtime Web)
 * Fallback: SpeechSynthesis systeme
 * 
 * Features:
 * - Streaming TTS avec Supertonic 3 (local, HD, 16kHz)
 * - Auto-restart en cas de crash (Ostinato)
 * - Cache memoire + IndexedDB (Riddi)
 * - Fallback systeme si modele non disponible
 * - Highlight synchro avec lecture
 */

import { settings } from './config.js';
import { getTTSEngine, TTS_CONFIG } from './tts-engine.js';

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

// Engine Supertonic 3
const ttsEngine = getTTSEngine();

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
// Normalisation texte pour TTS
// ──────────────────────────────────────────────────────────────

export function normaliserTextePourTTS(text, lang) {
  let t = text;
  t = t.replace(/['''']/g, "'");
  t = t.replace(/\u00ad/g, "");
  t = t.replace(/\xa0/g, " ");
  
  if (lang === "fr") {
    t = t.replace(/\bM\./g, "Monsieur")
         .replace(/\bMme\b/g, "Madame")
         .replace(/\bDr\b/g, "Docteur")
         .replace(/\betc\./g, "et cetera");
    const chiffresFr = ["zero", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix"];
    t = t.replace(/\b([0-9]|10)\b/g, (m) => chiffresFr[parseInt(m, 10)] || m);
  } else {
    t = t.replace(/\bMr\./g, "Mister")
         .replace(/\bMrs\./g, "Mistress")
         .replace(/\bDr\./g, "Doctor")
         .replace(/\betc\./g, "et cetera");
    const chiffresEn = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
    t = t.replace(/\b([0-9]|10)\b/g, (m) => chiffresEn[parseInt(m, 10)] || m);
  }
  return t.trim();
}

// ──────────────────────────────────────────────────────────────
// Segmentation texte avec pauses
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
    let currentText = "";
    
    subParts.forEach(sub => {
      if (!sub) return;
      currentText += sub;
      const symbol = sub.trim();
      if ([',', ';', ':', '!', '?', '.', '—'].includes(symbol)) {
        let pauseDuration = 250;
        if (symbol === '.' || symbol === '?' || symbol === '!') {
          pauseDuration = 500;
        } else if (symbol === ';' || symbol === ':') {
          pauseDuration = 300;
        } else if (symbol === '—') {
          pauseDuration = 350;
        }
        segments.push({
          text: currentText.trim(),
          speaker: speaker,
          pause: pauseDuration
        });
        currentText = "";
      }
    });
    if (currentText.trim()) {
      segments.push({
        text: currentText.trim(),
        speaker: speaker,
        pause: 150
      });
    }
  });
  return segments.filter(s => s.text.length > 0);
}

// ──────────────────────────────────────────────────────────────
// Detection genre voix
// ──────────────────────────────────────────────────────────────

function detecterGenreVoix(voice) {
  if (!voice) return false; 
  const name = voice.name.toLowerCase();
  const maleKeywords = ["guy", "ryan", "david", "henri", "claude", "thomas", "daniel", "nicolas", "albert", "paul", "georges", "bernard", "male", "homme"];
  return maleKeywords.some(keyword => name.includes(keyword));
}

// ──────────────────────────────────────────────────────────────
// Web Audio API — play audio buffer avec gestion sample rate
// ──────────────────────────────────────────────────────────────

function getAudioContext() {
  if (!audioContext || audioContext.state === 'closed') {
    // Use 48kHz for better quality playback
    audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
  }
  if (audioContext.state === 'suspended') {
    audioContext.resume();
  }
  return audioContext;
}

function playAudioBuffer(wavFloat32Array) {
  return new Promise((resolve) => {
    if (!wavFloat32Array || wavFloat32Array.length === 0) {
      resolve();
      return;
    }
    
    const ctx = getAudioContext();
    const sampleRate = TTS_CONFIG.sampleRate; // 44100 — Supertonic 3 native
    
    // Stop previous audio
    if (currentSourceNode) {
      try { currentSourceNode.stop(); } catch (e) { /* ignore */ }
      currentSourceNode = null;
    }
    
    // Worker sends Float32Array directly (already normalized -1..1)
    // Create AudioBuffer at the model's native sample rate
    const audioBuffer = ctx.createBuffer(1, wavFloat32Array.length, sampleRate);
    const channelData = audioBuffer.getChannelData(0);
    
    for (let i = 0; i < wavFloat32Array.length; i++) {
      let val = wavFloat32Array[i];
      // Safety: if somehow int16 values sneak through, normalize
      if (Math.abs(val) > 1.0) {
        val = val / 32768.0;
      }
      // Clamp to [-1, 1] to avoid distortion
      channelData[i] = Math.max(-1, Math.min(1, val));
    }
    
    // Create source and play — speed already baked in by the worker
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    
    source.connect(ctx.destination);
    source.start();
    currentSourceNode = source;
    
    source.onended = () => {
      currentSourceNode = null;
      resolve();
    };
  });
}

// ──────────────────────────────────────────────────────────────
// Init TTS — chargement modeles + UI
// ──────────────────────────────────────────────────────────────

export function initTTS() {
  function populateVoices() {
    const voiceSelect = document.getElementById('ttsVoice');
    const dialogueSelect = document.getElementById('ttsVoiceDialogue');
    if (!voiceSelect || !dialogueSelect) return;

    voiceSelect.innerHTML = "";
    dialogueSelect.innerHTML = '<option value="auto" selected>Opposé automatique 👤</option>';

    // Supertonic 3 voices (local)
    const superGroup = document.createElement('optgroup');
    superGroup.label = "🧠 Supertonic 3 (Local HD)";
    const supertonicVoices = [
      { id: "V1", name: "Sarah (Expressive, Féminine)", lang: "fr" },
      { id: "V2", name: "Daniel (Clair, Masculin)", lang: "fr" },
      { id: "V3", name: "Sophia (Claire, Féminine)", lang: "fr" },
      { id: "V4", name: "Aria (Douce, Féminine)", lang: "fr" },
      { id: "V5", name: "Arthur (Clair, Masculin)", lang: "fr" },
      { id: "V6", name: "Marie (Douce, Féminine)", lang: "fr" },
      { id: "V7", name: "Jean (Clair, Masculin)", lang: "fr" },
      { id: "V8", name: "Claire (Douce, Féminine)", lang: "fr" },
      { id: "V9", name: "Lucas (Clair, Masculin)", lang: "fr" },
      { id: "V10", name: "Emily (Clear, Female)", lang: "en" }
    ];
    
    supertonicVoices.forEach(v => {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = `🎙 ${v.name}`;
      if (v.lang === (settings.lang || 'fr')) opt.selected = true;
      superGroup.appendChild(opt);
    });
    voiceSelect.appendChild(superGroup);

    // Dialogue voices (Supertonic)
    const superGroupDiag = document.createElement('optgroup');
    superGroupDiag.label = "🧠 Supertonic 3 (Local HD)";
    supertonicVoices.forEach(v => {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = `🎙 ${v.name}`;
      superGroupDiag.appendChild(opt);
    });
    dialogueSelect.appendChild(superGroupDiag);

    // System voices (fallback)
    const allVoices = window.speechSynthesis.getVoices();
    const lang = settings.lang || "fr";
    const filteredVoices = allVoices.filter(v => v.lang.startsWith(lang));

    if (filteredVoices.length > 0) {
      const systemGroup = document.createElement('optgroup');
      systemGroup.label = "🔊 Voix Système (Fallback)";
      filteredVoices.forEach(v => {
        const opt = document.createElement('option');
        opt.value = `sys_${v.name}`;
        opt.textContent = `${v.name.replace("Apple ", "")}`;
        systemGroup.appendChild(opt);
      });
      voiceSelect.appendChild(systemGroup);

      const systemGroupDiag = document.createElement('optgroup');
      systemGroupDiag.label = "🔊 Voix Système (Fallback)";
      filteredVoices.forEach(v => {
        const opt = document.createElement('option');
        opt.value = `sys_${v.name}`;
        opt.textContent = `${v.name.replace("Apple ", "")}`;
        systemGroupDiag.appendChild(opt);
      });
      dialogueSelect.appendChild(systemGroupDiag);
    }

    // Set default voice
    const defaultVoice = supertonicVoices.find(v => v.lang === (settings.lang || 'fr'));
    if (defaultVoice) {
      voiceSelect.value = defaultVoice.id;
    }
  }

  populateVoices();

  if (window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = () => {
      populateVoices();
    };
  }

  // Initialize Supertonic 3 engine — manual download button
  const statusEl = document.getElementById('ttsStatus');
  const downloadBtn = document.getElementById('ttsDownloadBtn');
  const downloadProgress = document.getElementById('ttsDownloadProgress');
  const progressBar = document.getElementById('ttsProgressBar');
  const downloadStatus = document.getElementById('ttsDownloadStatus');
  
  if (downloadBtn) {
    downloadBtn.addEventListener('click', async () => {
      downloadBtn.disabled = true;
      downloadBtn.textContent = '⏳ Chargement en cours...';
      downloadProgress.classList.remove('hidden');
      progressBar.style.width = '0%';
      downloadStatus.textContent = 'Initialisation...';
      
      try {
        const loaded = await ttsEngine.loadModels(
          (progress) => {
            progressBar.style.width = progress + '%';
            downloadStatus.textContent = `Chargement: ${Math.round(progress)}%`;
          }
        );
        
        if (loaded) {
          downloadBtn.textContent = '✅ Modele charge';
          downloadBtn.classList.remove('btn-primary');
          downloadBtn.classList.add('btn-success');
          if (statusEl) {
            statusEl.textContent = "✅ Moteur Supertonic 3 prêt (Local HD)";
            statusEl.className = "tts-status text-green-400 font-semibold text-xs mt-2 text-center";
          }
        } else {
          downloadBtn.textContent = '⬇ Rétenter le chargement';
          if (statusEl) {
            statusEl.textContent = "⚠️ Moteur local indisponible. Voix système utilisée.";
            statusEl.className = "tts-status text-amber-400 font-semibold text-xs mt-2 text-center";
          }
        }
      } catch (err) {
        downloadBtn.textContent = '⬇ Rétenter le chargement';
        downloadBtn.disabled = false;
        if (statusEl) {
          statusEl.textContent = "⚠️ Erreur chargement: " + err.message;
          statusEl.className = "tts-status text-red-400 font-semibold text-xs mt-2 text-center";
        }
      }
      
      downloadProgress.classList.add('hidden');
    });
  }

  // UI event listeners
  const ttsPlayBtn = document.getElementById('ttsPlay');
  if (ttsPlayBtn) {
    ttsPlayBtn.disabled = false;
    ttsPlayBtn.style.opacity = "1";
    ttsPlayBtn.style.cursor = "pointer";
  }

  document.getElementById('ttsPlay').addEventListener('click', startSpeech);
  document.getElementById('ttsStop').addEventListener('click', stopSpeech);
  
  const rateEl = document.getElementById('ttsRate');
  if (rateEl) {
    rateEl.addEventListener('input', (e) => {
      document.getElementById('ttsRateValue').textContent = (e.target.value / 10).toFixed(1) + 'x';
      if (isSpeaking) {
        stopSpeech();
        startSpeech();
      }
    });
  }

  const voiceSelect = document.getElementById('ttsVoice');
  if (voiceSelect) {
    voiceSelect.addEventListener('change', () => {
      if (isSpeaking) {
        stopSpeech();
        startSpeech();
      }
    });
  }

  const dialogueSelect = document.getElementById('ttsVoiceDialogue');
  if (dialogueSelect) {
    dialogueSelect.addEventListener('change', () => {
      if (isSpeaking) {
        stopSpeech();
        startSpeech();
      }
    });
  }
}

// ──────────────────────────────────────────────────────────────
// Visibilite elements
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
  } else {
    const viewportWidth = iframe.clientWidth || window.innerWidth;
    return rect.left >= -10 && rect.left < viewportWidth - 10;
  }
}

function scanVisibleTtsElements() {
  if (!activeDocumentInstance) return [];
  const allElements = Array.from(activeDocumentInstance.querySelectorAll('p, li, h1, h2, h3'))
    .filter(el => el.textContent.trim().length > 0);
  return allElements.filter(isElementVisible);
}

// ──────────────────────────────────────────────────────────────
// Start/Stop speech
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

  // Highlight current block
  ttsElements.forEach(el => el.classList.remove('tts-reading-block'));
  activeElement.classList.add('tts-reading-block');

  if (isScrollMode) {
    activeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const statusEl = document.getElementById('ttsStatus');
  const engineStats = ttsEngine.getStats();
  
  if (statusEl) {
    if (engineStats.useSystemFallback) {
      statusEl.textContent = "🔊 Lecture (Voix système)";
      statusEl.className = "tts-status text-amber-400 font-semibold text-xs mt-2 text-center";
    } else {
      statusEl.textContent = `🧠 Lecture (Supertonic 3 | Cache: ${engineStats.cacheSize} chunks)`;
      statusEl.className = "tts-status text-green-400 font-semibold text-xs mt-2 text-center";
    }
  }

  ttsSegments = segmenterTexteAvecPauses(textToReadRaw);
  currentSegmentIndex = 0;

  speakCurrentSegment();
}

// ──────────────────────────────────────────────────────────────
// Speak current segment — avec Supertonic 3 ou fallback
// ──────────────────────────────────────────────────────────────

async function speakCurrentSegment() {
  if (!isSpeaking) return;

  if (currentSegmentIndex >= ttsSegments.length) {
    currentTtsIndex++;
    speakNextBlock();
    return;
  }

  const seg = ttsSegments[currentSegmentIndex];
  let cleanedText = normaliserTextePourTTS(seg.text, settings.lang);

  if (!cleanedText) {
    currentSegmentIndex++;
    speakCurrentSegment();
    return;
  }

  const rateVal = document.getElementById('ttsRate')?.value || '10';
  const speed = rateVal / 10;
  const voiceId = document.getElementById('ttsVoice')?.value || 'F2';
  const lang = settings.lang === "en" ? "en" : "fr";

  // Check if using system voice (prefix "sys_")
  const isSystemVoice = voiceId.startsWith('sys_');

  if (isSystemVoice) {
    // Use system TTS
    speakWithSystem(cleanedText, seg, speed);
  } else {
    // Use Supertonic 3 streaming
    await speakWithSupertonic(cleanedText, seg, speed, voiceId, lang);
  }
}

// ── Supertonic 3 streaming ──
// Track last audio playback promise to know when all chunks are done playing
let lastAudioPromise = Promise.resolve();

async function speakWithSupertonic(text, seg, speed, voiceId, lang) {
  if (!isSpeaking) return;

  try {
    const result = await ttsEngine.synthesizeStreaming(
      text,
      voiceId,
      lang,
      speed,
      (chunkIndex, totalChunks, wavFloat32Array, duration, chunkText) => {
        if (!isSpeaking) return;
        
        // Play audio chunk — chain to last, track as new last
        if (wavFloat32Array) {
          lastAudioPromise = lastAudioPromise.then(() => playAudioBuffer(wavFloat32Array));
        }
      },
      (error, chunkIndex) => {
        console.warn('[TTS] Chunk error:', error);
        ttsEngine.handleCrash(error);
      }
    );

    // Wait for all audio chunks to finish playing before next segment
    await lastAudioPromise;

    // After all chunks played, wait for pause then next segment
    if (isSpeaking) {
      currentSegmentIndex++;
      const pauseTime = seg.pause || 200;
      setTimeout(() => {
        if (isSpeaking) speakCurrentSegment();
      }, pauseTime);
    }

  } catch (error) {
    console.error('[TTS] Streaming error:', error);
    ttsEngine.handleCrash(error);
    // Fallback to system
    speakWithSystem(text, seg, speed);
  }
}

// ── System TTS fallback ──
function speakWithSystem(text, seg, speed) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = speed;
  utterance.lang = settings.lang === "en" ? "en-US" : "fr-FR";

  const voiceNarratorName = document.getElementById('ttsVoice')?.value || '';
  const allVoices = window.speechSynthesis.getVoices();

  if (voiceNarratorName.startsWith('sys_')) {
    const actualName = voiceNarratorName.slice(4);
    const matchedVoice = allVoices.find(v => v.name === actualName);
    if (matchedVoice) utterance.voice = matchedVoice;
  }

  utterance.onend = () => {
    currentAudioSource = null;
    if (isSpeaking) {
      currentSegmentIndex++;
      const pauseTime = seg.pause || 200;
      setTimeout(() => {
        speakCurrentSegment();
      }, pauseTime);
    }
  };

  utterance.onerror = (err) => {
    console.error("Speech Synthesis Error:", err);
    stopSpeech();
  };

  currentAudioSource = utterance;
  window.speechSynthesis.speak(utterance);
}

// ──────────────────────────────────────────────────────────────
// Stop speech
// ──────────────────────────────────────────────────────────────

export function stopSpeech() {
  // Stop current Web Audio playback
  if (currentSourceNode) {
    try { currentSourceNode.stop(); } catch (e) { /* ignore */ }
    currentSourceNode = null;
  }

  // Close audio context to release resources
  if (audioContext && audioContext.state !== 'closed') {
    try { audioContext.close(); } catch (e) { /* ignore */ }
    audioContext = null;
  }

  // Cancel system speech
  if (currentAudioSource) {
    currentAudioSource = null;
  }
  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }

  // Reset audio promise chain
  lastAudioPromise = Promise.resolve();

  // Signal worker to stop current synthesis
  if (ttsEngine.worker) {
    ttsEngine.worker.postMessage({ type: 'stop' });
  }

  isSpeaking = false;
  ttsElements.forEach(el => el.classList.remove('tts-reading-block'));
  
  const playBtn = document.getElementById('ttsPlay');
  if (playBtn) playBtn.textContent = "▶ Lire";
  
  const statusEl = document.getElementById('ttsStatus');
  if (statusEl) {
    statusEl.textContent = "⏹ Lecture arrêtée";
    statusEl.className = "tts-status text-muted text-xs mt-2 text-center";
  }
}