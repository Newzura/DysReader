/**
 * tts-engine.js — Phonon 40m (Gradium) en local, via le paquet phonon-tts (WASM + Web Worker).
 *
 * Fichiers hébergés avec le site : assets/models/phonon/{fr,en}/ et assets/vendor/phonon-tts/.
 * Poids du modèle : licence CC BY-NC 4.0 (usage non commercial, attribution à Gradium).
 *
 * API utilisée par tts.js :
 *   getTTSEngine(), engine.loadModels(onProgress, lang), engine.synthesize(text, voiceId, lang),
 *   engine.stop(), engine.handleCrash(err, lang), engine.getStats(), engine.setProgressHandler(fn)
 */
const BASE = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || '/';
const MODEL_ROOT = `${BASE}assets/models/phonon`;
const VENDOR_INDEX = `${BASE}assets/vendor/phonon-tts/index.js`;

export const TTS_CONFIG = {
  sampleRate: 24000,
  maxCrashes: 3,
  cacheMaxSize: 40
};

// id = nom de la voix dans le moteur, file = identifiant du fichier voices/<file>.safetensors
export const PHONON_VOICES = {
  fr: [
    { id: 'Augustin', label: 'Augustin (Masculin)', gender: 'M', file: 'Tek4tJXiX6_yvXq7' },
    { id: 'Arnaud', label: 'Arnaud (Masculin)', gender: 'M', file: 'aXMVwiUhITMrwPzd' },
    { id: 'Jules', label: 'Jules (Masculin)', gender: 'M', file: 'YKeBw3OV1RgpdhLh' },
    { id: 'Baptiste', label: 'Baptiste (Masculin)', gender: 'M', file: 'rqqeErpASHVQXHDd' },
    { id: 'Lucien', label: 'Lucien (Masculin)', gender: 'M', file: 'LIv4NaG8ay4Mhqtd' },
    { id: 'Marius', label: 'Marius (Masculin)', gender: 'M', file: 'biuhvu17TxVKOcyy' },
    { id: 'Noemie', label: 'Noémie (Féminine)', gender: 'F', file: 'FXxJ9mANRq6BCTX5' },
    { id: 'Helene', label: 'Hélène (Féminine)', gender: 'F', file: 'Vvakv7iWZCUrBooR' },
    { id: 'Coralie', label: 'Coralie (Féminine)', gender: 'F', file: 'ZeSg853xFACESHHI' },
    { id: 'Tiphaine', label: 'Tiphaine (Féminine)', gender: 'F', file: '0fvH6XAKvA748v2v' },
    { id: 'Maelys', label: 'Maëlys (Féminine)', gender: 'F', file: 's048cR1l2Jmu4k3B' },
    { id: 'Orianne', label: 'Orianne (Féminine)', gender: 'F', file: 'TUk4X11S6UytB3G6' },
    { id: 'Solene', label: 'Solène (Féminine)', gender: 'F', file: 'YhIHaAfQ0cQPDV9R' },
    { id: 'Ninon', label: 'Ninon (Féminine)', gender: 'F', file: 'qtPlUYAZ4EJDuWMm' },
    { id: 'Lilou', label: 'Lilou (Féminine)', gender: 'F', file: '4iKxBtHBRzr1YOph' }
  ],
  en: [
    { id: 'Easton', label: 'Easton (Male)', gender: 'M', file: 'LMDIYE0Oa377Qh6Z' },
    { id: 'Micah', label: 'Micah (Male)', gender: 'M', file: '40QrMVgAxFiUnP9f' },
    { id: 'Trevor', label: 'Trevor (Male)', gender: 'M', file: '0zLApsZfVLLNaEGl' },
    { id: 'Zoey', label: 'Zoey (Female)', gender: 'F', file: 'NbpkqMVS3CJeq2j8' },
    { id: 'Juniper', label: 'Juniper (Female)', gender: 'F', file: 'NIWIOv5vTi5eRMj8' },
    { id: 'Everly', label: 'Everly (Female)', gender: 'F', file: 'vjFyp2BcCyTlUmYb' },
    { id: 'Harper', label: 'Harper (Female)', gender: 'F', file: '4SZHfMpw-p46Ywgs' }
  ]
};

export function oppositeVoice(lang, voiceId) {
  const list = PHONON_VOICES[lang] || PHONON_VOICES.fr;
  const cur = list.find(v => v.id === voiceId) || list[0];
  return (list.find(v => v.gender !== cur.gender) || list[0]).id;
}

class LRUCache {
  constructor(maxSize) { this.maxSize = maxSize; this.map = new Map(); }
  get(key) {
    if (!this.map.has(key)) return null;
    const val = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }
  set(key, val) {
    if (this.map.size >= this.maxSize) this.map.delete(this.map.keys().next().value);
    this.map.set(key, val);
  }
  get size() { return this.map.size; }
}

function concatPcm(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

export class TTS_Engine {
  constructor() {
    this.instances = new Map();   // lang -> PhononTTS (une seule langue en mémoire à la fois)
    this.loading = new Map();     // lang -> Promise
    this.lib = null;
    this.useSystemFallback = false;
    this.crashCount = 0;
    this.maxCrashes = TTS_CONFIG.maxCrashes;
    this.cache = new LRUCache(TTS_CONFIG.cacheMaxSize);
    this.aborts = new Set();
    this.progressHandler = null;
  }

  get isLoaded() { return this.instances.size > 0; }
  get sampleRate() {
    const t = this.instances.values().next().value;
    return (t && t.sampleRate) || TTS_CONFIG.sampleRate;
  }

  setProgressHandler(fn) { this.progressHandler = fn; }

  _lang(lang) { return lang === 'en' ? 'en' : 'fr'; }

  _voice(lang, voiceId) {
    const list = PHONON_VOICES[lang];
    return (list.find(v => v.id === voiceId) || list[0]).id;
  }

  async _lib() {
    if (!this.lib) {
      // @vite-ignore : le paquet est servi tel quel (worker + wasm relatifs à son index.js)
      this.lib = await import(/* @vite-ignore */ new URL(VENDOR_INDEX, location.origin).href);
    }
    return this.lib;
  }

  loadModels(onProgress, lang = 'fr') {
    return this._ensure(this._lang(lang), onProgress).then(() => true);
  }

  _ensure(lang, onProgress) {
    if (this.instances.has(lang)) return Promise.resolve(this.instances.get(lang));
    if (this.loading.has(lang)) return this.loading.get(lang);

    const task = (async () => {
      const { PhononTTS } = await this._lib();
      for (const [l, t] of this.instances) {
        if (l !== lang) { try { t.dispose(); } catch (e) { /* ignore */ } this.instances.delete(l); }
      }
      const root = `${location.origin}${MODEL_ROOT}/${lang}`;
      const voices = {};
      for (const v of PHONON_VOICES[lang]) voices[v.id] = `${root}/voices/${v.file}.safetensors`;

      const tts = await PhononTTS.load({
        lang,
        quant: 'q8',
        model: {
          weights: { q8: `${root}/model.q8.gguf` },
          tokenizer: `${root}/tokenizer.json`,
          config: `${root}/config.json`,
          voices,
          defaultVoice: PHONON_VOICES[lang][0].id
        },
        onProgress: (e) => {
          const name = String((e && e.file) || '');
          if (name.includes('.gguf') && e.total) {
            const pct = Math.min(99, Math.round((e.loaded / e.total) * 100));
            if (onProgress) onProgress(pct);
            if (this.progressHandler) this.progressHandler(pct);
          }
        }
      });
      this.instances.set(lang, tts);
      this.useSystemFallback = false;
      this.crashCount = 0;
      if (onProgress) onProgress(100);
      if (this.progressHandler) this.progressHandler(100);
      return tts;
    })().finally(() => this.loading.delete(lang));

    this.loading.set(lang, task);
    return task;
  }

  // Synthétise un segment et renvoie un Float32Array (24 kHz), ou null si annulé.
  async synthesize(text, voiceId, lang = 'fr') {
    lang = this._lang(lang);
    const voice = this._voice(lang, voiceId);
    const key = `${lang}|${voice}|${text}`;
    const hit = this.cache.get(key);
    if (hit) return hit;

    const tts = await this._ensure(lang);
    const ac = new AbortController();
    this.aborts.add(ac);
    try {
      const chunks = [];
      for await (const pcm of tts.stream(text, { voice, temperature: 0.5, signal: ac.signal })) chunks.push(pcm);
      if (ac.signal.aborted) return null;
      const out = concatPcm(chunks);
      this.cache.set(key, out);
      return out;
    } finally {
      this.aborts.delete(ac);
    }
  }

  // Annule toutes les synthèses en cours ou en file d'attente.
  stop() {
    for (const ac of this.aborts) ac.abort();
    this.aborts.clear();
  }

  handleCrash(error, lang) {
    this.crashCount++;
    console.warn(`[TTS] Erreur #${this.crashCount}/${this.maxCrashes}:`, error && error.message ? error.message : error);
    const target = lang ? this._lang(lang) : null;
    for (const [l, t] of this.instances) {
      if (!target || l === target) { try { t.dispose(); } catch (e) { /* ignore */ } this.instances.delete(l); }
    }
    if (this.crashCount >= this.maxCrashes) {
      console.error('[TTS] Trop d\'erreurs, bascule sur la voix système');
      this.useSystemFallback = true;
    }
  }

  getStats() {
    const first = this.instances.values().next().value;
    return {
      isLoaded: this.isLoaded,
      useSystemFallback: this.useSystemFallback,
      crashCount: this.crashCount,
      cacheSize: this.cache.size,
      languages: [...this.instances.keys()],
      device: first ? first.device : null,
      threads: first ? first.threads : null
    };
  }

  dispose() {
    this.stop();
    for (const t of this.instances.values()) { try { t.dispose(); } catch (e) { /* ignore */ } }
    this.instances.clear();
  }
}

let ttsEngine = null;

export function getTTSEngine() {
  if (!ttsEngine) ttsEngine = new TTS_Engine();
  return ttsEngine;
}
