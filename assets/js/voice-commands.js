// --- START OF FILE assets/js/voice-commands.js ---
import { settings } from './config.js';

let voiceRecognition = null;
let isVoiceCommandActive = false;

export function getVoiceState() {
  return isVoiceCommandActive;
}

export function initVoiceCommands(callbacks = {}) {
  const panelBody = document.querySelector('#panelTts .panel-body');
  if (!panelBody) return;

  // 1. Toujours injecter la section vocale dans le DOM d'abord (pour pouvoir la griser sur les navigateurs incompatibles)
  let voiceSection = document.getElementById('voiceSectionRow');
  let micBtn;
  
  if (!voiceSection) {
    voiceSection = document.createElement('div');
    voiceSection.id = 'voiceSectionRow';
    voiceSection.className = 'control';
    voiceSection.style.borderBottom = '1px solid var(--border-color)';
    voiceSection.style.paddingBottom = '14px';
    voiceSection.style.marginBottom = '10px';
    voiceSection.innerHTML = `
      <label style="font-size: 0.8rem; font-weight: 700; margin-bottom: 4px; display: block;">🎙️ Commande Vocale (Mains-libres)</label>
      <button id="btnVoiceToggle" class="btn" type="button" style="width: 100%; justify-content: center; font-weight: 700; height: 38px;">🎤 Activer le micro</button>
    `;
    panelBody.insertBefore(voiceSection, panelBody.firstChild);
    micBtn = document.getElementById('btnVoiceToggle');
  } else {
    micBtn = document.getElementById('btnVoiceToggle');
    const cleanedBtn = micBtn.cloneNode(true);
    micBtn.parentNode.replaceChild(cleanedBtn, micBtn);
    micBtn = cleanedBtn;
  }

  // 2. Détection stricte de l'API de reconnaissance vocale native
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  
  if (!SpeechRecognition) {
    if (micBtn) {
      micBtn.innerHTML = '🎤 Non supporté sur ce navigateur';
      micBtn.style.opacity = '0.5';
      micBtn.style.pointerEvents = 'none';
      micBtn.style.cursor = 'not-allowed';
      micBtn.setAttribute('disabled', 'true');
      micBtn.style.backgroundColor = 'var(--border-color)';
      micBtn.style.color = 'var(--text-muted)';
    }
    return;
  }

  // 3. Initialisation de l'écoute si l'API est supportée par le navigateur
  let isMutedForSystemSpeech = false;

  const showVoicePopup = (message, isError = false) => {
    let popup = document.getElementById('dys-voice-popup');
    if (!popup) {
      popup = document.createElement('div');
      popup.id = 'dys-voice-popup';
      Object.assign(popup.style, {
        position: 'fixed',
        bottom: '65px',
        left: '20px',
        padding: '8px 14px',
        borderRadius: '8px',
        fontSize: '0.8rem',
        fontWeight: '700',
        boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
        zIndex: '10005',
        transition: 'all 0.2s ease',
        opacity: '0',
        transform: 'translateY(5px)',
        pointerEvents: 'none',
        fontFamily: 'var(--font-interface), sans-serif'
      });
      document.body.appendChild(popup);
    }
    
    popup.style.backgroundColor = isError ? '#ef4444' : '#1e293b';
    popup.style.color = '#ffffff';
    popup.textContent = message;
    
    setTimeout(() => {
      popup.style.opacity = '1';
      popup.style.transform = 'translateY(0)';
    }, 10);

    clearTimeout(popup.timer);
    popup.timer = setTimeout(() => {
      popup.style.opacity = '0';
      popup.style.transform = 'translateY(5px)';
    }, 3000);
  };

  if (!isVoiceCommandActive) {
    micBtn.innerHTML = '🎤 Activer le contrôle vocal';
  }

  micBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();

    if (!voiceRecognition) {
      voiceRecognition = new SpeechRecognition();
      voiceRecognition.lang = settings.lang || 'fr';
      voiceRecognition.continuous = false;
      voiceRecognition.interimResults = false;

      voiceRecognition.onstart = () => {
        if (!isMutedForSystemSpeech) {
          showVoicePopup("🎤 Écoute active : Dites 'Suivant', 'Précédent', 'Réglages' ou 'Page'");
        }
      };

      voiceRecognition.onresult = (event) => {
        const transcript = event.results[event.resultIndex][0].transcript.toLowerCase().trim();

        if (transcript.includes('suivant') || transcript.includes('suivante') || transcript.includes('tourne')) {
          if (callbacks.onNext) callbacks.onNext();
        } 
        else if (transcript.includes('précédent') || transcript.includes('précédente') || transcript.includes('retour')) {
          if (callbacks.onPrev) callbacks.onPrev();
        } 
        else if (transcript.includes('réglage') || transcript.includes('reglage') || transcript.includes('paramètre') || transcript.includes('parametre') || transcript.includes('option')) {
          showVoicePopup("⚙️ Ouverture des réglages...");
          if (callbacks.onToggleSettings) callbacks.onToggleSettings();
        } 
        else if (transcript.includes('page') || transcript.includes('où suis') || transcript.includes('ou suis')) {
          const txtPage = callbacks.onGetLocationInfo ? callbacks.onGetLocationInfo() : "";

          if (txtPage && txtPage !== "-") {
            showVoicePopup(`📍 ${txtPage}`);
            if (window.speechSynthesis) {
              window.speechSynthesis.cancel();
              const voiceAnswer = new SpeechSynthesisUtterance(txtPage.replace(/•/g, ', '));
              voiceAnswer.lang = settings.lang || 'fr';
              voiceAnswer.rate = 1.0;
              
              isMutedForSystemSpeech = true;
              try { voiceRecognition.stop(); } catch(e) {}

              voiceAnswer.onend = () => {
                isMutedForSystemSpeech = false;
                if (isVoiceCommandActive) {
                  try { voiceRecognition.start(); } catch(e) {}
                }
              };
              window.speechSynthesis.speak(voiceAnswer);
            }
          } else {
            showVoicePopup("📍 Position introuvable ou en cours de calcul.", true);
          }
        }
      };

      voiceRecognition.onend = () => {
        if (isVoiceCommandActive && !isMutedForSystemSpeech) {
          try { voiceRecognition.start(); } catch(e) {}
        }
      };

      voiceRecognition.onerror = (err) => {
        if (err.error === 'not-allowed') {
          showVoicePopup("🔒 Accès microphone bloqué dans vos permissions.", true);
          resetVoiceUi();
        } else if (err.error === 'network') {
          resetVoiceUi(); 
        }
      };
    }

    if (!isVoiceCommandActive) {
      isVoiceCommandActive = true;
      micBtn.innerHTML = '🟢 Écoute en cours...';
      micBtn.style.backgroundColor = '#22c55e';
      micBtn.style.color = '#ffffff';
      micBtn.style.borderColor = '#16a34a';
      try {
        voiceRecognition.start();
      } catch (startErr) {
        console.error("Échec démarrage micro :", startErr);
      }
    } else {
      resetVoiceUi();
      showVoicePopup("🎤 Contrôle vocal désactivé.");
    }
  });
}

export function resetVoiceUi() {
  isVoiceCommandActive = false;
  if (voiceRecognition) {
    try { voiceRecognition.stop(); } catch(e) {}
  }
  const btn = document.getElementById('btnVoiceToggle');
  if (btn) {
    btn.innerHTML = '🎤 Activer le contrôle vocal';
    btn.style.backgroundColor = '';
    btn.style.borderColor = '';
  }
}
// --- END OF FILE assets/js/voice-commands.js ---