/**
 * tts-engine.js — Bridge between tts.js and tts-worker.js
 *
 * Manages the Web Worker lifecycle, relays messages, and provides
 * the same API surface as the old inline engine so tts.js works unchanged.
 *
 * Public API:
 *   getTTSEngine()          → TTS_Engine singleton
 *   engine.loadModels(onProgress)    → Promise<boolean>
 *   engine.synthesizeStreaming(text, voiceId, lang, speed, onChunk, onError) → Promise
 *   engine.synthesizeWithSystem(...) → fallback (unchanged)
 *   engine.getStats()       → status object
 */

// ── Config ──
export const TTS_CONFIG = {
  modelBaseUrl: 'https://huggingface.co/Supertone/supertonic-3/resolve/main/onnx',
  styleBaseUrl: 'https://huggingface.co/Supertone/supertonic-3/resolve/main/voice_styles',
  sampleRate: 44100,       // Supertonic 3 native sample rate
  totalStep: 20,
  silenceDuration: 0.3,
  maxConcurrency: 2,
  maxRetries: 2,
  retryDelay: 1000,
  autoRestartDelay: 2000,
  maxCrashes: 3,
  cacheMaxSize: 200
};

// Map Supertonic voice IDs (V1..V10) to HF style keys
const VOICE_TO_STYLE = {
  'V1': 'F2',  // Sarah → F2
  'V2': 'M2',  // Daniel → M2
  'V3': 'F3',  // Sophia → F3
  'V4': 'F4',  // Aria → F4
  'V5': 'M1',  // Arthur → M1
  'V6': 'F1',  // Marie → F1
  'V7': 'M3',  // Jean → M3
  'V8': 'F5',  // Claire → F5
  'V9': 'M4',  // Lucas → M4
  'V10': 'F1'  // Emily → F1 (English)
};

// ── LRU Cache ──
class LRUCache {
  constructor(maxSize) {
    this.maxSize = maxSize;
    this.cache = new Map();
  }
  
  get(key) {
    if (!this.cache.has(key)) return null;
    const val = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, val);
    return val;
  }
  
  set(key, val) {
    if (this.cache.size >= this.maxSize) {
      const first = this.cache.keys().next().value;
      this.cache.delete(first);
    }
    this.cache.set(key, val);
  }
  
  get size() { return this.cache.size; }
}

// ── Semaphore ──
class Semaphore {
  constructor(max) {
    this.max = max;
    this.current = 0;
    this.queue = [];
  }
  
  async acquire() {
    return new Promise(resolve => {
      if (this.current < this.max) {
        this.current++;
        resolve();
      } else {
        this.queue.push({ resolve });
      }
    });
  }
  
  release() {
    this.current--;
    if (this.queue.length > 0) {
      this.current++;
      const { resolve } = this.queue.shift();
      resolve();
    }
  }
}

// ── TTS Engine (bridge to Web Worker) ──
export class TTS_Engine {
  constructor() {
    this.worker = null;
    this.isLoaded = false;
    this.useSystemFallback = false;
    this.crashCount = 0;
    this.maxCrashes = TTS_CONFIG.maxCrashes;
    this.semaphore = new Semaphore(TTS_CONFIG.maxConcurrency);
    this.cache = new LRUCache(TTS_CONFIG.cacheMaxSize);
    this.availableStyles = [];
    this._messageHandlers = new Map();
    this._resolveReady = null;
    this._rejectReady = null;
    
    this._initWorker();
  }
  
  _initWorker() {
    try {
      this.worker = new Worker('./assets/js/tts-worker.js');
      this.worker.onmessage = (e) => this._handleWorkerMessage(e.data);
      this.worker.onerror = (err) => {
        console.error('[TTS Engine] Worker error:', err.message);
        this._emit('error', new Error(err.message));
      };
    } catch (err) {
      console.error('[TTS Engine] Failed to create worker:', err);
      this.useSystemFallback = true;
    }
  }
  
  _handleWorkerMessage(msg) {
    switch (msg.type) {
      case 'ready':
        this.isLoaded = msg.isLoaded;
        if (msg.styleKeys) this.availableStyles = msg.styleKeys;
        if (this._resolveReady) {
          this._resolveReady(msg.isLoaded);
          this._resolveReady = null;
          this._rejectReady = null;
        }
        this._emit('ready', msg);
        break;
        
      case 'progress':
        this._emit('progress', msg);
        break;
        
      case 'audio':
        this._emit('audio', msg);
        break;
        
      case 'audioChunk':
        this._emit('audioChunk', msg);
        break;
        
      case 'error':
        console.warn('[TTS Engine] Worker error:', msg.message, 'phase:', msg.phase);
        this._emit('error', new Error(msg.message));
        if (this._rejectReady) {
          this._rejectReady(new Error(msg.message));
          this._resolveReady = null;
          this._rejectReady = null;
        }
        break;
        
      case 'log':
        console.log('[TTS Worker]', msg.message);
        break;
        
      case 'pong':
        this.isLoaded = msg.isLoaded;
        break;
    }
  }
  
  _on(event, handler) { this._messageHandlers.set(event, handler); }
  _emit(event, data) {
    const handler = this._messageHandlers.get(event);
    if (handler) handler(data);
  }
  
  // ── Public: Load models (called via button click) ──
  loadModels(onProgress) {
    return new Promise((resolve, reject) => {
      if (this.isLoaded) { resolve(true); return; }
      
      this._resolveReady = resolve;
      this._rejectReady = reject;
      
      this._on('progress', (msg) => {
        if (onProgress && msg.phase === 'load') {
          const pct = Math.round((msg.current / msg.total) * 100);
          onProgress(pct);
        }
      });
      
      this._on('error', (err) => {
        if (this._rejectReady) {
          this.useSystemFallback = true;
          this._rejectReady(err);
        }
      });
      
      // Build style URLs
      const styleKeys = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'];
      const styleURLs = styleKeys.map(k => `${TTS_CONFIG.styleBaseUrl}/${k}.json`);
      
      this.worker.postMessage({
        type: 'loadModels',
        modelBaseURL: TTS_CONFIG.modelBaseUrl,
        styleURLs,
        totalStep: TTS_CONFIG.totalStep
      });
      
      // Timeout after 60s
      setTimeout(() => {
        if (this._rejectReady) {
          this.useSystemFallback = true;
          this._rejectReady(new Error('Timeout loading models (60s)'));
          this._resolveReady = null;
          this._rejectReady = null;
        }
      }, 60000);
    });
  }
  
  // ── Public: Streaming synthesis ──
  async synthesizeStreaming(text, voiceId, lang, speed, onChunkReady, onError) {
    if (!this.isLoaded) {
      this.useSystemFallback = true;
      onError?.(new Error('Models not loaded'));
      return;
    }
    
    return new Promise(async (resolve, reject) => {
      let chunkIndex = 0;
      let totalChunks = 1;
      const semaphore = this.semaphore;
      
      await semaphore.acquire();
      
      const handler = (msg) => {
        if (msg.type === 'audioChunk') {
          chunkIndex = msg.index + 1;
          totalChunks = msg.total;
          if (onChunkReady) {
            onChunkReady(msg.index, msg.total, msg.wavFloat32Array, msg.duration, text);
          }
        } else if (msg.type === 'progress' && msg.phase === 'done') {
          semaphore.release();
          this._off('audioChunk', handler);
          this._off('error', errHandler);
          resolve({ totalChunks: chunkIndex, totalDuration: 0 });
        } else if (msg.type === 'error') {
          semaphore.release();
          this._off('audioChunk', handler);
          this._off('error', errHandler);
          onError?.(msg, chunkIndex);
          reject(msg);
        }
      };
      
      const errHandler = (err) => {
        semaphore.release();
        this._off('audioChunk', handler);
        this._off('error', errHandler);
        onError?.(err, chunkIndex);
        reject(err);
      };
      
      this._on('audioChunk', handler);
      this._on('error', errHandler);
      
      // Map voice ID to style key
      const styleKey = VOICE_TO_STYLE[voiceId] || (voiceId.startsWith('F') || voiceId.startsWith('M') ? voiceId : 'F2');
      
      this.worker.postMessage({
        type: 'synthesizeStreaming',
        text,
        lang: lang || 'fr',
        speed: speed || 1.0,
        styleKey,
        silenceDuration: TTS_CONFIG.silenceDuration,
        totalStep: TTS_CONFIG.totalStep
      });
    });
  }
  
  _off(event, handler) {
    const current = this._messageHandlers.get(event);
    // Simple single-handler support (good enough for our use case)
    if (current === handler) this._messageHandlers.delete(event);
  }
  
  // ── System TTS fallback ──
  async synthesizeWithSystem(text, voiceId, lang, speed, onChunkReady, onError) {
    return new Promise((resolve) => {
      try {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang === 'fr' ? 'fr-FR' : 'en-US';
        utterance.rate = speed || 1.0;
        
        const allVoices = window.speechSynthesis.getVoices();
        const matchedVoice = allVoices.find(v => v.name.includes(voiceId?.replace(/[MF]\d/, '') || '') || v.lang.startsWith(lang));
        if (matchedVoice) utterance.voice = matchedVoice;
        
        const duration = text.length / (150 * (speed || 1.0));
        onChunkReady?.(0, 1, null, duration, text);
        
        utterance.onend = () => resolve({ totalChunks: 1, totalDuration: duration });
        utterance.onerror = (err) => { onError?.(err, 0); resolve({ totalChunks: 1, totalDuration: 0 }); };
        
        window.speechSynthesis.speak(utterance);
      } catch (e) {
        onError?.(e, 0);
        resolve({ totalChunks: 1, totalDuration: 0 });
      }
    });
  }
  
  // ── Crash handling ──
  handleCrash(error) {
    this.crashCount++;
    console.warn(`[TTS] Crash #${this.crashCount}/${this.maxCrashes}:`, error.message);
    
    if (this.crashCount >= this.maxCrashes) {
      console.error('[TTS] Too many crashes, switching to system TTS');
      this.useSystemFallback = true;
      this.crashCount = 0;
    } else {
      setTimeout(() => this._restartModels(), TTS_CONFIG.autoRestartDelay);
    }
  }
  
  async _restartModels() {
    console.log('[TTS] Restarting worker...');
    if (this.worker) {
      this.worker.postMessage({ type: 'cleanup' });
      await new Promise(r => setTimeout(r, 500));
    }
    this.isLoaded = false;
    this.useSystemFallback = false;
    await this.loadModels();
  }
  
  // ── Stats ──
  getStats() {
    return {
      isLoaded: this.isLoaded,
      useSystemFallback: this.useSystemFallback,
      crashCount: this.crashCount,
      cacheSize: this.cache.size,
      maxConcurrency: this.semaphore.max,
      currentConcurrency: this.semaphore.current,
      availableStyles: this.availableStyles
    };
  }
  
  // ── Cleanup ──
  dispose() {
    if (this.worker) {
      this.worker.postMessage({ type: 'cleanup' });
      this.worker.terminate();
      this.worker = null;
    }
    this.isLoaded = false;
  }
}

// ── Singleton ──
let ttsEngine = null;

export function getTTSEngine() {
  if (!ttsEngine) ttsEngine = new TTS_Engine();
  return ttsEngine;
}
