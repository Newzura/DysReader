/**
 * tts-worker.js — Supertonic 3 TTS pipeline inside a Web Worker
 *
 * Isolates all ONNX Runtime Web computation from the main thread to:
 *  1. Prevent UI freezes during model loading and inference
 *  2. Enable SharedArrayBuffer + multithreaded WASM (with COI)
 *  3. Avoid Out-Of-Memory crashes via sequential loading + explicit GC hints
 *
 * Messages expected (from main thread):
 *   { type: 'loadModels', modelBaseURL, styleURLs, totalStep }
 *   { type: 'synthesize', text, lang, speed, styleKey }
 *   { type: 'synthesizeStreaming', text, lang, speed, styleKey, silenceDuration }
 *   { type: 'cleanup' }
 *
 * Messages sent (to main thread):
 *   { type: 'log', message }
 *   { type: 'progress', phase, current, total }
 *   { type: 'ready', isLoaded }
 *   { type: 'error', message, phase }
 *   { type: 'audio', wavFloat32Array, sampleRate, duration }
 *   { type: 'audioChunk', index, total, wavFloat32Array, duration }
 */

/* ── Import ONNX Runtime (WASM only, no WebGPU) ── */
importScripts('./ort.wasm.min.js');

// ort is exposed globally — access via self.ort

/* ── WASM configuration ── */
const THREAD_COUNT = navigator.hardwareConcurrency || 4;

// Set WASM flags BEFORE any model is loaded
self.ort.env.wasm.simd = true;
self.ort.env.wasm.numThreads = THREAD_COUNT;

console.log(`[TTS Worker] WASM: SIMD=${self.ort.env.wasm.simd}, threads=${self.ort.env.wasm.numThreads}`);

/* ── State ── */
let sessions = null;      // { duration_predictor, text_encoder, vector_estimator, vocoder }
let textProcessor = null; // UnicodeProcessor
let cfgs = null;          // tts.json parsed
let styles = {};          // { 'M1': Style, 'F2': Style, ... }
let isLoaded = false;
let totalStepDefault = 20;
let shouldStop = false;   // stop flag checked during synthesis loops

/* ── UnicodeProcessor (from Supertonic reference) ── */
const AVAILABLE_LANGS = ['en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi', 'na'];

class UnicodeProcessor {
  constructor(indexer) { this.indexer = indexer; }

  preprocessText(text, lang) {
    text = text.normalize('NFKD');
    const emojiPattern = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;
    text = text.replace(emojiPattern, '');
    const replacements = {
      '–': '-', '‑': '-', '—': '-', '_': ' ',
      '\u201C': '"', '\u201D': '"', '\u2018': "'", '\u2019': "'",
      '´': "'", '`': "'", '[': ' ', ']': ' ', '|': ' ', '/': ' ', '#': ' ',
      '→': ' ', '←': ' '
    };
    for (const [k, v] of Object.entries(replacements)) {
      text = text.replaceAll(k, v);
    }
    text = text.replace(/[♥☆♡©\\]/g, '');
    const exprReplacements = { '@': ' at ', 'e.g.,': 'for example, ', 'i.e.,': 'that is, ' };
    for (const [k, v] of Object.entries(exprReplacements)) {
      text = text.replaceAll(k, v);
    }
    text = text.replace(/ ,/g, ',').replace(/ \./g, '.').replace(/ !/g, '!').replace(/ \?/g, '?')
               .replace(/ ;/g, ';').replace(/ :/g, ':').replace(/ '/g, "'");
    while (text.includes('""')) text = text.replace('""', '"');
    while (text.includes("''")) text = text.replace("''", "'");
    while (text.includes('``')) text = text.replace('``', '`');
    text = text.replace(/\s+/g, ' ').trim();
    if (!/[.!?;:,'"')\]}…。」』】〉》›»]$/.test(text)) text += '.';
    if (!AVAILABLE_LANGS.includes(lang)) throw new Error(`Invalid language: ${lang}`);
    return `<${lang}>${text}</${lang}>`;
  }

  call(textList, langList) {
    const processedTexts = textList.map((t, i) => this.preprocessText(t, langList[i]));
    const textIdsLengths = processedTexts.map(t => t.length);
    const maxLen = Math.max(...textIdsLengths);
    const textIds = processedTexts.map(text => {
      const row = new Array(maxLen).fill(0);
      for (let j = 0; j < text.length; j++) {
        const cp = text.codePointAt(j);
        row[j] = (cp < this.indexer.length) ? this.indexer[cp] : 0;
      }
      return row;
    });
    const textMask = this.lengthToMask(textIdsLengths, maxLen);
    return { textIds, textMask };
  }

  lengthToMask(lengths, maxLen) {
    const actualMaxLen = maxLen || Math.max(...lengths);
    return lengths.map(len => {
      const row = new Array(actualMaxLen).fill(0.0);
      for (let j = 0; j < Math.min(len, actualMaxLen); j++) row[j] = 1.0;
      return [row];
    });
  }
}

/* ── Style class ── */
class Style {
  constructor(ttlTensor, dpTensor) { this.ttl = ttlTensor; this.dp = dpTensor; }
}

/* ── Model loading (sequential with anti-OOM) ── */
function createSessionOptions() {
  // WASM auto-loaded by ort.min.js on first use
  return {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  };
}

function gcHint() {
  // Force JS garbage collection hint (works when COI + SharedArrayBuffer)
  // Also null out large intermediates
  if (self.gc) self.gc(); // V8 flag --expose-gc
}

async function loadSingleModel(url, options) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status}`);
  const buffer = await response.arrayBuffer();
  // Create session from ArrayBuffer — ORT takes ownership
  const session = await self.ort.InferenceSession.create(buffer, options);
  // Explicitly null the buffer so GC can reclaim ~100MB+ per model
  return session;
}

async function loadModels(modelBaseURL, styleURLs, customTotalStep) {
  try {
    if (customTotalStep) totalStepDefault = customTotalStep;
    const sessionOptions = createSessionOptions();
    const modelFiles = [
      { name: 'duration_predictor', key: 'duration_predictor' },
      { name: 'text_encoder', key: 'text_encoder' },
      { name: 'vector_estimator', key: 'vector_estimator' },
      { name: 'vocoder', key: 'vocoder' }
    ];

    sessions = {};

    // ── Load each model sequentially with GC delay between ──
    for (let i = 0; i < modelFiles.length; i++) {
      const m = modelFiles[i];
      const url = `${modelBaseURL}/${m.name}.onnx`;
      self.postMessage({ type: 'progress', phase: 'load', current: i + 1, total: modelFiles.length, model: m.name });
      
      sessions[m.key] = await loadSingleModel(url, sessionOptions);
      
      // 500ms delay between models for GC to run
      if (i < modelFiles.length - 1) {
        await new Promise(r => setTimeout(r, 500));
        gcHint();
      }
    }

    // ── Load config (tts.json) ──
    const cfgResponse = await fetch(`${modelBaseURL}/tts.json`);
    cfgs = await cfgResponse.json();

    // ── Load text processor (unicode_indexer.json) ──
    const idxResponse = await fetch(`${modelBaseURL}/unicode_indexer.json`);
    const indexer = await idxResponse.json();
    textProcessor = new UnicodeProcessor(indexer);

    // ── Load voice styles ──
    if (styleURLs && styleURLs.length > 0) {
      for (const su of styleURLs) {
        const key = su.split('/').pop().replace('.json', '');
        const resp = await fetch(su);
        const styleData = await resp.json();
        
        const ttlFlat = new Float32Array(styleData.style_ttl.data.flat(Infinity));
        const dpFlat = new Float32Array(styleData.style_dp.data.flat(Infinity));
        const ttlTensor = new self.ort.Tensor('float32', ttlFlat, styleData.style_ttl.dims);
        const dpTensor = new self.ort.Tensor('float32', dpFlat, styleData.style_dp.dims);
        
        styles[key] = new Style(ttlTensor, dpTensor);
        gcHint();
      }
    }

    isLoaded = true;
    self.postMessage({ type: 'ready', isLoaded: true, styleKeys: Object.keys(styles) });
    console.log(`[TTS Worker] All models loaded. Styles: ${Object.keys(styles).join(', ')}`);

  } catch (err) {
    console.error('[TTS Worker] Model load error:', err);
    self.postMessage({ type: 'error', message: err.message, phase: 'load' });
    isLoaded = false;
  }
}

/* ── Text chunking (from Supertonic reference) ── */
function chunkText(text, maxLen) {
  if (typeof text !== 'string') throw new Error('chunkText expects a string');
  const paragraphs = text.trim().split(/\n\s*\n+/).filter(p => p.trim());
  const chunks = [];
  for (const paragraph of paragraphs) {
    const sentences = paragraph.trim().split(/(?<=[.!?])\s+/);
    let current = '';
    for (const sentence of sentences) {
      if (current.length + sentence.length + 1 <= maxLen) {
        current += (current ? ' ' : '') + sentence;
      } else {
        if (current) chunks.push(current.trim());
        current = sentence;
      }
    }
    if (current) chunks.push(current.trim());
  }
  return chunks.length > 0 ? chunks : [text.trim()];
}

/* ── Sample noisy latent ── */
function sampleNoisyLatent(duration) {
  const bsz = duration.length;
  const maxDur = Math.max(...duration);
  const sampleRate = cfgs.ae.sample_rate;
  const baseChunkSize = cfgs.ae.base_chunk_size;
  const chunkCompress = cfgs.ttl.chunk_compress_factor;
  const latentDim = cfgs.ttl.latent_dim;

  const wavLenMax = Math.floor(maxDur * sampleRate);
  const chunkSize = baseChunkSize * chunkCompress;
  const latentLen = Math.floor((wavLenMax + chunkSize - 1) / chunkSize);
  const latentDimVal = latentDim * chunkCompress;

  // Generate Gaussian noise via Box-Muller
  const xt = [];
  for (let b = 0; b < bsz; b++) {
    const batch = [];
    for (let d = 0; d < latentDimVal; d++) {
      const row = [];
      for (let t = 0; t < latentLen; t++) {
        const u1 = Math.max(0.0001, Math.random());
        const u2 = Math.random();
        row.push(Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2));
      }
      batch.push(row);
    }
    xt.push(batch);
  }

  // Build latent mask based on actual duration
  const wavLengths = duration.map(d => Math.floor(d * sampleRate));
  const latentLengths = wavLengths.map(len => Math.floor((len + chunkSize - 1) / chunkSize));
  const latentMask = [];
  for (let i = 0; i < bsz; i++) {
    const row = new Array(latentLen).fill(0.0);
    for (let j = 0; j < Math.min(latentLengths[i], latentLen); j++) row[j] = 1.0;
    latentMask.push([row]);
  }

  // Apply mask to xt
  for (let b = 0; b < bsz; b++) {
    for (let d = 0; d < latentDimVal; d++) {
      for (let t = 0; t < latentLen; t++) {
        xt[b][d][t] *= latentMask[b][0][t];
      }
    }
  }

  return { xt, latentMask };
}

/* ── Full inference pipeline (single text chunk) ── */
async function infer(text, lang, style, totalStep, speed, onProgress) {
  const bsz = 1;

  // 1. Process text -> get token IDs array
  const textIdsArray = textProcessor.call([text], [lang]).textIds[0];
  const sequenceLength = textIdsArray.length;

  // 2. Build tensors — hybrid types per Supertonic 3 ONNX model
  //    text_ids:  int64 (token indices)
  //    text_mask: float32 (attention mask)
  //    CRITICAL: keep idsData and maskData alive until the LAST usage of their tensors.
  //    ONNX Runtime Web reads the underlying TypedArray lazily; nulling early = crash.

  let idsData = new BigInt64Array(sequenceLength);
  for (let i = 0; i < sequenceLength; i++) {
    idsData[i] = BigInt(textIdsArray[i]);
  }
  const text_ids = new self.ort.Tensor('int64', idsData, [1, sequenceLength]);

  let maskData = new Float32Array(sequenceLength);
  maskData.fill(1.0);
  const text_mask = new self.ort.Tensor('float32', maskData, [1, 1, sequenceLength]);

  // 3. Duration predictor
  const dpOutputs = await sessions.duration_predictor.run({
    text_ids,
    style_dp: style.dp,
    text_mask
  });
  const duration = Array.from(dpOutputs.duration.data).map(d => Number(d) / speed);

  // Cleanup DP output only
  dpOutputs.duration.dispose();
  // idsData stays alive — text_ids reused in encoder below
  gcHint();
  if (onProgress) onProgress('duration', 1, 3);

  // 4. Text encoder — diagnose expected types
  console.log("[TTS Worker] text_encoder inputNames:", sessions.text_encoder.inputNames);
  console.log("[TTS Worker] duration_predictor inputNames:", sessions.duration_predictor.inputNames);
  console.log("[TTS Worker] dp outputs:", Object.keys(dpOutputs));
  const encoderInputs = {
    text_ids,
    style_ttl: style.ttl,
    text_mask
  };
  const textEncOutputs = await sessions.text_encoder.run(encoderInputs);
  const textEmb = textEncOutputs.text_emb;

  // Cleanup encoder — both text_ids and idsData are done now
  text_ids.dispose();
  idsData = null;
  gcHint();
  if (onProgress) onProgress('encoder', 2, 3);

  // 5. Sample noisy latent
  const { xt: xtInit, latentMask } = sampleNoisyLatent(duration);
  const latentMaskFlat = new Float32Array(latentMask.flat(2));
  const latentMaskTensor = new self.ort.Tensor('float32', latentMaskFlat, [bsz, 1, latentMask[0][0].length]);
  const totalStepTensor = new self.ort.Tensor('float32', new Float32Array(bsz).fill(totalStep), [bsz]);

  let xt = xtInit;

  // 6. Denoising loop (vector estimator) — text_mask still used here
  // Stable dimensions from xtInit — xt is mutated every step so reading xt[0][0].length fails on step 1+
  const latentDim = xtInit[0].length;
  const latentLen = xtInit[0][0].length;

  for (let step = 0; step < totalStep; step++) {
    if (shouldStop) {
      self.postMessage({ type: 'log', message: 'Synthesis stopped (user requested)' });
      return { wav: [], duration };
    }
    const currentStepTensor = new self.ort.Tensor('float32', new Float32Array(bsz).fill(step), [bsz]);
    const xtFlat = new Float32Array(xt.flat(2));
    const xtTensor = new self.ort.Tensor('float32', xtFlat, [bsz, latentDim, latentLen]);

    const veOutputs = await sessions.vector_estimator.run({
      noisy_latent: xtTensor,
      text_emb: textEmb,
      style_ttl: style.ttl,
      latent_mask: latentMaskTensor,
      text_mask,
      current_step: currentStepTensor,
      total_step: totalStepTensor
    });

    const denoised = Array.from(veOutputs.denoised_latent.data);

    // Cleanup step tensors
    currentStepTensor.dispose();
    xtTensor.dispose();
    veOutputs.denoised_latent.dispose();

    // Reshape to 3D — [bsz, latentDim, latentLen] strict reconstruction
    xt = [];
    let idx = 0;
    for (let b = 0; b < bsz; b++) {
      const batch = [];
      for (let d = 0; d < latentDim; d++) {
        const row = [];
        for (let t = 0; t < latentLen; t++) {
          row.push(denoised[idx++]);
        }
        batch.push(row);
      }
      xt.push(batch);
    }

    if (onProgress && step % 5 === 0) onProgress('denoise', step + 1, totalStep);
  }

  // Cleanup vector estimator — NOW safe to free maskData (last usage of text_mask done)
  textEmb.dispose();
  text_mask.dispose();
  maskData = null;
  latentMaskTensor.dispose();
  totalStepTensor.dispose();
  gcHint();

  // 7. Vocoder — generate waveform
  const finalXtFlat = new Float32Array(xt.flat(2));
  const finalXtTensor = new self.ort.Tensor('float32', finalXtFlat, [bsz, latentDim, latentLen]);

  const vocoderOutputs = await sessions.vocoder.run({ latent: finalXtTensor });
  const wav = Array.from(vocoderOutputs.wav_tts.data).map(x => Number(x));

  finalXtTensor.dispose();
  vocoderOutputs.wav_tts.dispose();
  gcHint();

  if (onProgress) onProgress('vocoder', 3, 3);

  return { wav, duration };
}

/* ── Message handler ── */
self.onmessage = async (e) => {
  const msg = e.data;

  switch (msg.type) {
    case 'loadModels': {
      self.postMessage({ type: 'progress', phase: 'init', current: 0, total: 5, message: 'Initialisation...' });
      await loadModels(msg.modelBaseURL, msg.styleURLs, msg.totalStep);
      break;
    }

    case 'synthesize': {
      shouldStop = false;
      if (!isLoaded) {
        self.postMessage({ type: 'error', message: 'Models not loaded', phase: 'synthesize' });
        break;
      }
      try {
        const styleKey = msg.styleKey || 'F2';
        const style = styles[styleKey];
        if (!style) {
          self.postMessage({ type: 'error', message: `Style '${styleKey}' not loaded. Available: ${Object.keys(styles).join(', ')}`, phase: 'synthesize' });
          break;
        }
        
        const lang = msg.lang || 'fr';
        const speed = msg.speed || 1.0;
        const totalStep = msg.totalStep || totalStepDefault;
        const maxLen = (lang === 'ko' || lang === 'ja') ? 120 : 300;
        
        const chunks = chunkText(msg.text, maxLen);
        
        // Process first chunk
        const { wav, duration } = await infer(chunks[0], lang, style, totalStep, speed, (phase, cur, total) => {
          self.postMessage({ type: 'progress', phase, current: cur, total });
        });
        
        const sampleRate = cfgs.ae.sample_rate;
        self.postMessage({
          type: 'audio',
          wavFloat32Array: new Float32Array(wav),
          sampleRate,
          duration: duration[0],
          chunkIndex: 0,
          totalChunks: chunks.length
        });
        
        // Process remaining chunks (if any)
        for (let i = 1; i < chunks.length; i++) {
          const { wav: w, duration: d } = await infer(chunks[i], lang, style, totalStep, speed, (phase, cur, total) => {
            self.postMessage({ type: 'progress', phase, current: cur, total });
          });
          
          self.postMessage({
            type: 'audio',
            wavFloat32Array: new Float32Array(w),
            sampleRate,
            duration: d[0],
            chunkIndex: i,
            totalChunks: chunks.length
          });
          
          gcHint();
        }
        
      } catch (err) {
        console.error('[TTS Worker] Synthesis error:', err);
        self.postMessage({ type: 'error', message: err.message, phase: 'synthesize' });
      }
      break;
    }

    case 'synthesizeStreaming': {
      shouldStop = false;
      if (!isLoaded) {
        self.postMessage({ type: 'error', message: 'Models not loaded', phase: 'synthesizeStreaming' });
        break;
      }
      try {
        const styleKey = msg.styleKey || 'F2';
        const style = styles[styleKey];
        if (!style) {
          self.postMessage({ type: 'error', message: `Style '${styleKey}' not loaded`, phase: 'synthesizeStreaming' });
          break;
        }
        
        const lang = msg.lang || 'fr';
        const speed = msg.speed || 1.0;
        const totalStep = msg.totalStep || totalStepDefault;
        const silenceDuration = msg.silenceDuration || 0.3;
        const maxLen = (lang === 'ko' || lang === 'ja') ? 120 : 300;
        
        const chunks = chunkText(msg.text, maxLen);
        const sampleRate = cfgs.ae.sample_rate;
        
        for (let i = 0; i < chunks.length; i++) {
          if (shouldStop) break;
          const { wav, duration } = await infer(chunks[i], lang, style, totalStep, speed, (phase, cur, total) => {
            self.postMessage({ type: 'progress', phase, current: cur, total });
          });
          
          // Add silence between chunks (except last)
          let finalWav = wav;
          if (i < chunks.length - 1) {
            const silenceLen = Math.floor(silenceDuration * sampleRate);
            finalWav = [...wav, ...new Array(silenceLen).fill(0)];
          }
          
          self.postMessage({
            type: 'audioChunk',
            index: i,
            total: chunks.length,
            wavFloat32Array: new Float32Array(finalWav),
            duration: duration[0] + (i < chunks.length - 1 ? silenceDuration : 0)
          });
          
          gcHint();
        }
        
        self.postMessage({ type: 'progress', phase: 'done', current: 1, total: 1 });
        
      } catch (err) {
        console.error('[TTS Worker] Streaming error:', err);
        self.postMessage({ type: 'error', message: err.message, phase: 'synthesizeStreaming' });
      }
      break;
    }

    case 'cleanup': {
      // Dispose all sessions and tensors
      if (sessions) {
        for (const key in sessions) {
          try { sessions[key].dispose(); } catch (e) {}
        }
        sessions = null;
      }
      for (const key in styles) {
        try { styles[key].ttl.dispose(); styles[key].dp.dispose(); } catch (e) {}
      }
      styles = {};
      textProcessor = null;
      cfgs = null;
      isLoaded = false;
      gcHint();
      self.postMessage({ type: 'ready', isLoaded: false });
      break;
    }

    case 'ping': {
      self.postMessage({ type: 'pong', isLoaded });
      break;
    }

    case 'stop': {
      shouldStop = true;
      self.postMessage({ type: 'log', message: 'Stop signal received' });
      break;
    }

    default:
      console.warn('[TTS Worker] Unknown message:', msg.type);
  }
};

self.postMessage({ type: 'log', message: 'TTS Worker initialized' });
