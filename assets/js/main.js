// --- START OF FILE assets/js/main.js ---
import { defaultSettings, settings, loadSettings, saveSettings } from './config.js';
import { 
  initIndexedDB, 
  saveBookToLocalDb, 
  getBookFromLocalDb, 
  updateBookBookmark, 
  getIndexedDbInstance, 
  deleteBookFromLocalDb 
} from './db.js';
import { applyAnnotationToDOM } from './linguistics.js';
import { initTTS, setTtsContext, speakNextBlock, stopSpeech, isSpeaking, startSpeech } from './tts.js';
import { initVoiceCommands, resetVoiceUi } from './voice-commands.js';
import { 
  exportConfigurationJson, importConfigurationJson, populatePdfModalSelect, 
  exportBookByOpeningItSilently, exportColorizedEpub 
} from './export.js';
import { 
  initUIElements, syncSettingsToUI, showMenus, hideMenus, 
  togglePanel, isMenuOpen, hideAllPanels, toggleUiDysMode,
  initUiCallbacks 
} from './ui.js';
import { 
  initLibraryCallbacks, loadBookShelf, initFileLoader 
} from './library.js';
import { 
  setReaderCallbacks, loadBookFromArrayBuffer, resetReaderState, getActiveDoc, handleBookNav,
  applyAllSettings 
} from './reader.js';

let view = null; 
let currentBookId = null;
let activeDocument = null; 
let activeBody = null;     
let isBookInitializing = false; 

// --- Cross-Origin Isolation check (Web Worker + SharedArrayBuffer) ---
if (window.crossOriginIsolated) {
  console.log('[DysReader] ✅ Cross-Origin Isolation: ACTIVE — SharedArrayBuffer + WASM multithreading enabled');
} else {
  console.warn('[DysReader] ⚠️ COOP/COEP Service Worker not registered — a secure context is required.');
  console.warn('[DysReader]   🔑 Pour tester la RAM locale, utilisez IMPERATIFMENT :');
  console.warn('[DysReader]      http://localhost:8090  ou  http://127.0.0.1:8090');
  console.warn('[DysReader]   (l\'IP reseau 192.168.x.x n\'est PAS un contexte securise)');
  console.warn('[DysReader]   TTS switchera vers WASM single-thread (plus lent mais fonctionnel).');
}

// --- Enregistrement du Service Worker PWA (100% Hors-ligne) ---
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./service-worker.js')
      .then(reg => console.log('🚀 [PWA] Service Worker enregistré !', reg))
      .catch(err => console.warn('❌ [PWA] Échec d\'enregistrement', err));
  });
}

// --- GESTION EN DIRECT DES TRANSITIONS DE VUES ET DU LECTEUR ---
function switchView(viewName) {
  const lib = document.getElementById('libraryView');
  const reader = document.getElementById('readerView');
  
  if (viewName === 'library') {
    lib.classList.remove('hidden');
    reader.classList.add('hidden');
    document.body.className = "view-library";
    stopSpeech();
    
    document.documentElement.style.removeProperty('--bg-color');
    document.body.style.backgroundColor = '';
  } else {
    lib.classList.add('hidden');
    reader.classList.remove('hidden');
    document.body.className = "view-reader";
  }
}

function loadLocalBook(id) {
  const db = getIndexedDbInstance();
  if (!db) return;
  const transaction = db.transaction(["books"], "readonly");
  const store = transaction.objectStore("books");
  const request = store.get(id);
  request.onsuccess = () => {
    const record = request.result;
    if (record) {
      currentBookId = id;
      loadBookFromArrayBuffer(record.data, record.name, record.lastPosition, record.id);
    }
  };
}

// --- GESTION EN DIRECT DE LA BIBLIOTHÈQUE ET DU PIED DE PAGE ---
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
      displayParts.push("Avancement : " + progressPercent + "%");
    }

    if (sectionIndex !== null) displayParts.push(`Chapitre ${sectionIndex}`);
    if (chapterPageStr) displayParts.push(chapterPageStr);

    locationInfo.textContent = displayParts.length > 0 ? displayParts.join(' • ') : "-";

  } catch (err) {
    console.warn(err);
    locationInfo.textContent = "-";
  }
}

function startDysReaderApp() {
  console.log("🚀 [DysReader] Démarrage de l'application...");
  loadSettings();
  initIndexedDB()
    .then(async (databaseInstance) => {
      if (databaseInstance) {
        console.log("💾 [DysReader] Stockage IndexedDB prêt.");
        
        // Liaison des callbacks de la bibliothèque d'IndexedDB
        initLibraryCallbacks({
          loadLocalBook: (id) => loadLocalBook(id),
          onBookDeleted: (id) => {
            resetReaderState();
          },
          loadBookFromArrayBuffer: (arrayBuffer, filename) => loadBookFromArrayBuffer(arrayBuffer, filename)
        });

        // --- Onboarding / Préchargement automatique du Petit Prince ---
        try {
          const transaction = databaseInstance.transaction(["books"], "readonly");
          const store = databaseInstance.transaction(["books"], "readonly").objectStore("books");
          const countRequest = store.count();
          
          countRequest.onsuccess = async () => {
            if (countRequest.result === 0) {
              console.log("📚 Bibliothèque vide. Pré-chargement du Petit Prince...");
              const response = await fetch('./public/Le-Petit-Prince.epub');
              if (response.ok) {
                const arrayBuffer = await response.arrayBuffer();
                const defaultId = "petit_prince_demo_999";
                const titleToSave = "Le Petit Prince - Antoine de Saint-Exupéry";
                
                await saveBookToLocalDb(defaultId, "Le-Petit-Prince.epub", titleToSave, arrayBuffer);
                console.log("✨ Le Petit Prince a été ajouté avec succès !");
                loadBookShelf();
              }
            } else {
              loadBookShelf();
            }
          };
        } catch (e) {
          console.warn("Impossible de pré-charger le livre d'exemple :", e);
          loadBookShelf();
        }
      }

      console.log("⚙️ [DysReader] Initialisation de l'interface graphique...");
      
      // 1. Initialiser le dictionnaire de voix TTS (Système)
      initTTS();

      // 2. Configuration des Callbacks de l'interface utilisateur
      initUiCallbacks({
        applyAllSettings: () => applyAllSettings(),
        switchView: (viewName) => switchView(viewName)
      });
      initUIElements();

      // 3. Liaison des callbacks de Foliate-JS
      setReaderCallbacks({
        isMenuOpen: () => isMenuOpen(),
        hideMenus: () => hideMenus(),
        hideAllPanels: () => hideAllPanels(),
        switchView: (viewName) => switchView(viewName)
      });

      // 4. Initialisation bilingue mains-libres sécurisée (passée en callbacks découplés)
      initVoiceCommands({
        onNext: () => { stopSpeech(); if (view) view.next(); },
        onPrev: () => { stopSpeech(); if (view) view.prev(); },
        onToggleSettings: () => togglePanel('panelSettings'),
        onGetLocationInfo: () => {
          const infoEl = document.getElementById('locationInfo');
          return infoEl ? infoEl.textContent.trim() : "";
        }
      });

      console.log("📂 [DysReader] Zone de dépôt de fichiers active.");
      initFileLoader();
    })
    .catch((err) => {
      console.error("❌ [DysReader] Échec IndexedDB :", err);
      initUIElements();
      initFileLoader();
    });
}

// Initialisation globale de l'UI
const exportStateBtn = document.getElementById('exportStateBtn');
if (exportStateBtn) exportStateBtn.addEventListener('click', exportConfigurationJson);

const importStateInput = document.getElementById('importStateInput');
if (importStateInput) importStateInput.addEventListener('change', (e) => importConfigurationJson(e, syncSettingsToUI));

document.getElementById('convertPdfBtn').addEventListener('click', (ev) => {
  ev.preventDefault(); ev.stopPropagation();
  document.getElementById('pdfModal').classList.remove('hidden');
  populatePdfModalSelect();
});

document.getElementById('closePdfModal').addEventListener('click', (ev) => {
  ev.preventDefault(); ev.stopPropagation();
  document.getElementById('pdfModal').classList.add('hidden');
});

document.getElementById('btnConvertLocalPdf').addEventListener('click', (ev) => {
  ev.preventDefault(); ev.stopPropagation();
  const select = document.getElementById('pdfSelectBook');
  const bookId = select.value;
  if (!bookId) {
    alert("Veuillez sélectionner un livre.");
    return;
  }
  exportBookByOpeningItSilently(bookId, loadBookFromArrayBuffer, getActiveDoc);
});

document.getElementById('pdfFileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(evt) {
    const arrayBuffer = evt.target.result;
    const id = file.name.replace(/\s+/g, '_') + '_' + file.size;
    saveBookToLocalDb(id, file.name, file.name, arrayBuffer).then(() => {
      loadBookShelf();
      exportBookByOpeningItSilently(id, loadBookFromArrayBuffer, getActiveDoc);
    });
  };
  reader.readAsArrayBuffer(file);
});

const footerPrev = document.getElementById('btnFooterPrev');
if (footerPrev) footerPrev.addEventListener('click', (ev) => { ev.stopPropagation(); handleBookNav('prev'); });

const footerNext = document.getElementById('btnFooterNext');
if (footerNext) footerNext.addEventListener('click', (ev) => { ev.stopPropagation(); handleBookNav('next'); });

// Barre de progression
const progressBar = document.getElementById('progressBar');
const progressFill = document.getElementById('progressFill');
const progressHandle = document.getElementById('progressHandle');
let isDraggingProgress = false;

function updateProgressBar(fraction) {
  if (!progressFill || !progressHandle) return;
  const percent = Math.round(fraction * 100);
  progressFill.style.width = percent + '%';
  progressHandle.style.left = percent + '%';
  if (progressBar) {
    progressBar.setAttribute('aria-valuenow', percent);
  }
}

function handleProgressClick(ev) {
  if (!progressBar || !view) return;
  const rect = progressBar.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const fraction = Math.max(0, Math.min(1, x / rect.width));
  goToFraction(fraction);
}

function handleProgressDrag(ev) {
  if (!isDraggingProgress || !progressBar || !view) return;
  const rect = progressBar.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const fraction = Math.max(0, Math.min(1, x / rect.width));
  updateProgressBar(fraction);
}

async function goToFraction(fraction) {
  if (!view) return;
  try {
    // Utiliser la méthode goTo de Foliate avec une fraction
    const target = fraction;
    await view.goTo(target);
  } catch (err) {
    console.warn('Impossible d\'aller à cette position', err);
  }
}

if (progressBar) {
  progressBar.addEventListener('click', handleProgressClick);
  progressBar.addEventListener('mousedown', (ev) => {
    isDraggingProgress = true;
    handleProgressDrag(ev);
  });
}

document.addEventListener('mousemove', handleProgressDrag);
document.addEventListener('mouseup', () => {
  if (isDraggingProgress && progressBar && view) {
    const rect = progressBar.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const fraction = Math.max(0, Math.min(1, x / rect.width));
    goToFraction(fraction);
  }
  isDraggingProgress = false;
});

// Modal "Aller à"
const goToModal = document.getElementById('goToModal');
const btnGoTo = document.getElementById('btnGoTo');
const btnGoToCancel = document.getElementById('btnGoToCancel');
const btnGoToConfirm = document.getElementById('btnGoToConfirm');
const goToValue = document.getElementById('goToValue');
const goToUnit = document.getElementById('goToUnit');

if (btnGoTo && goToModal) {
  btnGoTo.addEventListener('click', () => {
    goToValue.value = '';
    goToValue.min = '0';
    goToValue.max = '100';
    goToUnit.textContent = '%';
    goToModal.showModal();
    goToValue.focus();
  });
}

if (btnGoToCancel && goToModal) {
  btnGoToCancel.addEventListener('click', () => {
    goToModal.close();
  });
}

if (btnGoToConfirm && goToModal) {
  btnGoToConfirm.addEventListener('click', async () => {
    const value = parseInt(goToValue.value, 10);
    const type = document.querySelector('input[name="goToType"]:checked')?.value;
    
    if (isNaN(value) || value < 0) {
      alert('Veuillez entrer une valeur valide');
      return;
    }
    
    goToModal.close();
    
    if (type === 'percent') {
      if (value > 100) {
        alert('Le pourcentage ne peut pas dépasser 100%');
        return;
      }
      await goToFraction(value / 100);
    } else if (type === 'page') {
      // Pour les pages, on utilise la fraction approximative
      // TODO: Améliorer avec le vrai nombre de pages total
      const totalPages = 100; // Valeur par défaut
      const fraction = Math.min(1, value / totalPages);
      await goToFraction(fraction);
    }
  });
}

// Fermer les modals avec Échap ou clic extérieur
document.querySelectorAll('.modal').forEach(modal => {
  modal.addEventListener('click', (ev) => {
    if (ev.target === modal) {
      modal.close();
    }
  });
});

// Bouton raccourcis clavier
const btnShortcuts = document.getElementById('btnShortcuts');
const shortcutsModal = document.getElementById('shortcutsModal');

if (btnShortcuts && shortcutsModal) {
  btnShortcuts.addEventListener('click', () => {
    shortcutsModal.showModal();
  });
}

// Raccourci clavier ? pour les raccourcis
document.addEventListener('keydown', (ev) => {
  if (ev.key === '?' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
    const active = document.activeElement;
    const tag = active && active.tagName ? active.tagName.toUpperCase() : '';
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
      ev.preventDefault();
      if (shortcutsModal) shortcutsModal.showModal();
    }
  }
});

const themeToggle = document.getElementById('themeToggle');
if (themeToggle) {
  themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') || 'dark';
    const target = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', target);
    localStorage.setItem('dysreader_app_theme', target);
  });
}
const savedAppTheme = localStorage.getItem('dysreader_app_theme') || 'dark';
document.documentElement.setAttribute('data-theme', savedAppTheme);

// Bootstrapping
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", startDysReaderApp);
} else {
  startDysReaderApp();
}
// --- END OF FILE assets/js/main.js ---