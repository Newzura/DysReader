import { settings } from './config.js';
import { getBookFromLocalDb, getIndexedDbInstance } from './db.js';
import { annotateText, applyAnnotationToDOM } from './linguistics.js';

export function exportConfigurationJson() {
  const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(settings, null, 2));
  const downloadAnchor = document.createElement('a');
  downloadAnchor.setAttribute("href", dataStr);
  downloadAnchor.setAttribute("download", "dysreader_profil.json");
  downloadAnchor.click();
}

export function importConfigurationJson(e, syncCallback) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(evt) {
    try {
      const imported = JSON.parse(evt.target.result);
      Object.assign(settings, imported);
      if (syncCallback) syncCallback();
    } catch (err) {
      alert("Erreur de format.");
    }
  };
  reader.readAsText(file);
}

export function populatePdfModalSelect() {
  const select = document.getElementById('pdfSelectBook');
  const db = getIndexedDbInstance();
  if (!select || !db) return;
  select.innerHTML = '<option value="">-- Sélectionner un livre --</option>';

  const transaction = db.transaction(["books"], "readonly");
  const store = transaction.objectStore("books");

  store.openCursor().onsuccess = (event) => {
    const cursor = event.target.result;
    if (cursor) {
      const record = cursor.value;
      const opt = document.createElement('option');
      opt.value = record.id;
      opt.textContent = record.title || record.name;
      select.appendChild(opt);
      cursor.continue();
    }
  };
}

// Ouvre silencieusement le livre sous un masque de chargement opaque, puis déclenche l'exportation
export async function exportBookByOpeningItSilently(bookId, loadBookCallback, getActiveDocCallback) {
  try {
    const record = await getBookFromLocalDb(bookId);
    if (!record) {
      throw new Error("Impossible de trouver le livre.");
    }

    // --- Avertissement UX Dynamique ---
    const sizeMb = (record.data.byteLength / (1024 * 1024)).toFixed(1);
    const estPages = Math.max(15, Math.round(record.data.byteLength / 7500)); // Estimation du nombre de pages
    const estTime = sizeMb > 4 ? "2 à 3 minutes" : "1 à 2 minutes";

    const proceed = confirm(`⚠️ Génération de PDF Dys\n\nCe livre fait environ ${estPages} pages (${sizeMb} Mo).\nLe temps de traitement estimé est de ${estTime}.\n\nVoulez-vous lancer la génération ?`);
    if (!proceed) return;

    // Écran de chargement opaque
    const backdrop = document.createElement('div');
    backdrop.id = 'pdf-export-backdrop';
    Object.assign(backdrop.style, {
      position: 'fixed', top: '0', left: '0', width: '100vw', height: '100vh',
      backgroundColor: '#ffffff', zIndex: '99999', display: 'flex',
      flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      fontFamily: 'var(--font-interface), sans-serif'
    });

    backdrop.innerHTML = `
      <div style="font-size: 1.5rem; font-weight: bold; color: #2563eb; margin-bottom: 12px;">Génération de votre PDF Dys...</div>
      <div id="backdrop-progress-status" style="font-size: 1rem; color: #1e293b; margin-bottom: 16px;">Initialisation...</div>
      <div style="width: 280px; background: #e2e8f0; height: 8px; border-radius: 4px; overflow: hidden;">
        <div id="backdrop-progress-bar" style="width: 5%; height: 100%; background: #2563eb; transition: width 0.2s;"></div>
      </div>
    `;

    const backdropStatus = backdrop.querySelector('#backdrop-progress-status');
    const backdropBar = backdrop.querySelector('#backdrop-progress-bar');
    document.body.appendChild(backdrop);

    // Charge le livre via l'orchestrateur
    await loadBookCallback(record.data, record.name, record.lastPosition);

    const checkInterval = setInterval(async () => {
      const activeDoc = getActiveDocCallback();
      if (activeDoc) {
        clearInterval(checkInterval);
        try {
          backdropStatus.innerText = "Application des filtres typographiques...";
          backdropBar.style.width = "30%";
          await runSingleRenderPdfExport(record.data, record.title || record.name, backdropStatus, backdropBar);
          document.getElementById('pdfModal').classList.add('hidden');
          const backBtn = document.getElementById('btnBackToLibrary');
          if (backBtn) backBtn.click();
        } catch (exportError) {
          console.error(exportError);
          alert("Erreur lors de la génération : " + exportError.message);
        } finally {
          if (backdrop) backdrop.remove();
        }
      }
    }, 100);

  } catch (err) {
    alert("Une erreur est survenue lors de l'exportation : " + err.message);
  }
}

// ──────────────────────────────────────────────────────────────
// Moteur d'export PDF v3 — window.print() via iframe dédiée
//
// Approche : on construit un DOM propre dans une iframe cachée,
// avec @media print + @page + print-color-adjust: exact.
// Le navigateur génère le PDF natif (texte vectoriel, couleurs OK).
//
// Améliorations clés :
//  1. Ordre du spine EPUB (content.opf)
//  2. Images en base64 (data URI)
//  3. SVG <image> → <img> simple pour les couvertures
//  4. window.print() — pas de jsPDF/html2canvas
// ──────────────────────────────────────────────────────────────

async function runSingleRenderPdfExport(arrayBuffer, title, backdropStatus, backdropBar) {
  try {
    const zip = await JSZip.loadAsync(arrayBuffer);

    // ── 1. Extraire toutes les images ──
    const imageMap = {};
    zip.forEach((path, entry) => {
      const ext = path.split('.').pop().toLowerCase();
      if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) {
        imageMap[path] = entry;
      }
    });

    if (backdropStatus) backdropStatus.innerText = `Chargement des images (${Object.keys(imageMap).length})...`;
    if (backdropBar) backdropBar.style.width = "10%";

    // ── 2. Convertir les images en data URI (base64) ──
    const imageDataUri = {};
    for (const [name, entry] of Object.entries(imageMap)) {
      try {
        const uint8Array = await entry.async('uint8array');
        const b64 = btoa(String.fromCharCode(...uint8Array));
        const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };
        const mimeType = mimeMap[name.split('.').pop().toLowerCase()] || 'image/png';
        imageDataUri[name] = `data:${mimeType};base64,${b64}`;
      } catch (e) {
        console.warn(`[IMG skip] ${name}:`, e.message);
      }
    }

    // ── 3. Parser le content.opf pour l'ordre du spine ──
    const htmlEntries = [];
    let spineOrder = null;

    const opfEntry = zip.file('OEBPS/content.opf') || zip.file('content.opf') ||
                     Object.values(zip.files).find(e => e.name.endsWith('.opf'));

    if (opfEntry) {
      try {
        const opfText = await opfEntry.async('string');
        const opfParser = new DOMParser();
        const opfDoc = opfParser.parseFromString(opfText, 'application/xml');
        const manifest = {};
        opfDoc.querySelectorAll('manifest > item').forEach(item => {
          manifest[item.getAttribute('id')] = item.getAttribute('href');
        });
        const spineItems = [];
        opfDoc.querySelectorAll('spine > itemref').forEach(ref => {
          const href = manifest[ref.getAttribute('idref')];
          if (href) spineItems.push(href);
        });
        if (spineItems.length > 0) {
          spineOrder = spineItems;
          console.log(`[PDF] Spine: ${spineItems.length} items`);
        }
      } catch (e) {
        console.warn("[PDF] Erreur parsing spine:", e);
      }
    }

    // Collecter les fichiers HTML/XHTML
    const htmlByName = {};
    zip.forEach((path, entry) => {
      if (path.endsWith('.html') || path.endsWith('.xhtml')) {
        htmlByName[path] = entry;
      }
    });

    // Trier selon le spine ou alphabetiquement
    if (spineOrder) {
      for (const spineHref of spineOrder) {
        const baseDir = Object.keys(htmlByName)[0]?.substring(0, Object.keys(htmlByName)[0].lastIndexOf('/') + 1) || '';
        const fullPath = baseDir + spineHref.split('/').pop();
        if (htmlByName[fullPath]) {
          htmlEntries.push({ name: fullPath, entry: htmlByName[fullPath] });
        } else {
          const fileName = spineHref.split('/').pop();
          for (const [key, entry] of Object.entries(htmlByName)) {
            if (key.endsWith(fileName)) {
              htmlEntries.push({ name: key, entry });
              break;
            }
          }
        }
      }
    } else {
      const allEntries = Object.entries(htmlByName);
      allEntries.sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true, sensitivity: 'base' }));
      for (const [name, entry] of allEntries) {
        htmlEntries.push({ name, entry });
      }
    }

    if (backdropStatus) backdropStatus.innerText = `Traitement du contenu...`;

    // ── 4. Construire le contenu HTML complet ──
    const activeConfig = {
      font: settings.font,
      fontSize: settings.fontSize + '%',
      lineHeight: settings.lineHeight / 100,
      letterSpacing: settings.letterSpacing / 100 + 'em'
    };

    let bodyContent = '';
    const totalChapters = htmlEntries.length;

    for (let i = 0; i < totalChapters; i++) {
      const stepPercent = 15 + Math.floor((i / totalChapters) * 60);
      if (backdropStatus) backdropStatus.innerText = `Chapitre ${i + 1}/${totalChapters}`;
      if (backdropBar) backdropBar.style.width = `${stepPercent}%`;

      const { name: entryName, entry } = htmlEntries[i];
      const rawContent = await entry.async('string');

      const internalParser = new DOMParser();
      const mimeType = entryName.endsWith('.xhtml') ? 'application/xhtml+xml' : 'text/html';
      const virtualDoc = internalParser.parseFromString(rawContent, mimeType);
      const rootNode = virtualDoc.body || virtualDoc.documentElement;

      // Resoudre les images
      const entryDir = entryName.substring(0, entryName.lastIndexOf('/') + 1);

      // Remplacer les <img> src par data URI
      virtualDoc.querySelectorAll('img').forEach(img => {
        let src = img.getAttribute('src') || '';
        if (src.startsWith('data:') || src.startsWith('http')) return;
        const fullPath = entryDir + src;
        let dataUri = imageDataUri[fullPath];
        if (!dataUri) {
          const fileName = src.split('/').pop();
          for (const [key, val] of Object.entries(imageDataUri)) {
            if (key.endsWith(fileName)) { dataUri = val; break; }
          }
        }
        if (dataUri) img.setAttribute('src', dataUri);
      });

      // Remplacer les SVG <image> par <img> simple
      const svgImageTags = virtualDoc.getElementsByTagNameNS('http://www.w3.org/2000/svg', 'image');
      for (let s = 0; s < svgImageTags.length; s++) {
        const svgImg = svgImageTags[s];
        let href = svgImg.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || svgImg.getAttribute('href') || '';
        if (href.startsWith('data:') || href.startsWith('http')) {
          const svgParent = svgImg.parentElement;
          const newImg = virtualDoc.createElement('img');
          newImg.setAttribute('src', href);
          if (svgParent) svgParent.replaceWith(newImg);
          continue;
        }
        const fullPath = entryDir + href;
        let dataUri = imageDataUri[fullPath];
        if (!dataUri) {
          const fileName = href.split('/').pop();
          for (const [key, val] of Object.entries(imageDataUri)) {
            if (key.endsWith(fileName)) { dataUri = val; break; }
          }
        }
        if (dataUri) {
          const svgParent = svgImg.parentElement;
          const newImg = virtualDoc.createElement('img');
          newImg.setAttribute('src', dataUri);
          if (svgParent) svgParent.replaceWith(newImg);
        }
      }

      // Extraire et annoter le texte
      const walker = virtualDoc.createTreeWalker(
        rootNode,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode: function(node) {
            const parent = node.parentNode;
            if (!parent) return NodeFilter.FILTER_REJECT;
            const tag = parent.tagName.toUpperCase();
            if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA'].includes(tag)) return NodeFilter.FILTER_REJECT;
            return node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          }
        }
      );

      let hasContent = false;
      let chapterHtml = '';

      while (walker.nextNode()) {
        const textRaw = walker.currentNode.nodeValue.trim();
        if (textRaw.length === 0) continue;
        hasContent = true;
        chapterHtml += `<p class="annotated">${annotateText(textRaw, settings)}</p>`;
      }

      if (hasContent) {
        bodyContent += `<div class="chapter-wrapper">${chapterHtml}</div>`;
      }

      // Liberer la memoire
      virtualDoc.documentElement.innerHTML = '';
    }

    // ── 5. Construire le HTML complet de l'iframe ──
    if (backdropStatus) backdropStatus.innerText = "Preparation de l'impression...";
    if (backdropBar) backdropBar.style.width = "80%";

    const printHtml = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<title>${title} — DysReader</title>
<style>
/* ── @page : marges larges pour confort visuel ── */
@page {
  size: A4 portrait;
  margin: 30mm 30mm 30mm 30mm;
}

/* ── Conservation des couleurs (fond + texte) ── */
body, body * {
  -webkit-print-color-adjust: exact !important;
  print-color-adjust: exact !important;
  color-adjust: exact !important;
}

/* ── Styles de base ── */
body {
  font-family: ${activeConfig.font} !important;
  font-size: ${activeConfig.fontSize} !important;
  line-height: ${Math.max(activeConfig.lineHeight, 1.6)} !important; /* Min 1.6 pour confort */
  letter-spacing: ${activeConfig.letterSpacing} !important;
  color: #1a1a1a !important; /* Gris fonce plutot que noir pur */
  background: #fafaf5 !important; /* Blanc cassé chaud pour réduire contraste excessif */
  margin: 0;
  padding: 0;
  max-width: 70ch; /* Limite largeur de lecture */
  margin-left: auto;
  margin-right: auto;
}

/* ── Paragraphes avec espacement accru ── */
p {
  font-family: inherit !important;
  color: #1a1a1a !important;
  display: block !important;
  margin-bottom: 1.8em !important; /* Espacement accru entre paragraphes */
  margin-top: 0 !important;
  text-align: left !important;
  padding: 0.3em 0 !important; /* Padding vertical pour respiration */
  text-indent: 0 !important; /* Pas d'indentation, espacement suffit */
}

/* ── Images ── */
img {
  max-width: 100% !important;
  height: auto !important;
  display: block !important;
  margin: 1em auto !important;
  page-break-inside: avoid !important;
}

svg {
  max-width: 100% !important;
  height: auto !important;
  display: block !important;
  margin: 1em auto !important;
  page-break-inside: avoid !important;
}

/* ── Sauts de page entre chapitres ── */
.chapter-wrapper {
  page-break-after: always !important;
  break-after: page !important;
  margin-bottom: 0 !important;
}

.chapter-wrapper:last-child {
  page-break-after: avoid !important;
  break-after: avoid !important;
}

/* ── Annotations DYS (couleurs) ── */
.syl-1 {
  color: ${settings.colorSyl1} !important;
  font-weight: 500;
}

.syl-2 {
  color: ${settings.colorSyl2} !important;
  font-weight: 500;
}

.digraph {
  text-decoration: underline !important;
  text-decoration-color: ${settings.colorDigraph} !important;
  text-decoration-thickness: 2px !important;
}

.silent {
  color: ${settings.colorSilent} !important;
  opacity: 0.6;
}

/* ── Cacher tout ce qui n'est pas le contenu ── */
@media print {
  @page { margin: 25mm 20mm 25mm 20mm; }

  /* Masquer les meta elements */
  style, script, meta, link, title { display: none !important; }
}
</style>
</head>
<body>${bodyContent}
</body>
</html>`;

    // ── 6. Injecter dans une iframe cachee et lancer print() ──
    const iframe = document.createElement('iframe');
    Object.assign(iframe.style, {
      position: 'fixed', top: '-9999px', left: '-9999px',
      width: '0', height: '0', border: '0', visibility: 'hidden'
    });
    document.body.appendChild(iframe);

    iframe.contentDocument.open();
    iframe.contentDocument.write(printHtml);
    iframe.contentDocument.close();

    // Attendre que les images soient chargees dans l'iframe
    const printDone = new Promise((resolve, reject) => {
      const doc = iframe.contentDocument;
      const images = doc.querySelectorAll('img');

      if (images.length === 0) {
        resolve();
        return;
      }

      let loaded = 0;
      images.forEach(img => {
        if (img.complete) {
          loaded++;
          if (loaded === images.length) resolve();
        } else {
          img.onload = img.onerror = () => {
            loaded++;
            if (loaded === images.length) resolve();
          };
        }
      });

      // Timeout de securite (30s max)
      setTimeout(() => resolve(), 30000);
    });

    await printDone;

    if (backdropStatus) backdropStatus.innerText = "Ouverture de la boite de dialogue d'impression...";
    if (backdropBar) backdropBar.style.width = "95%";

    // Petit delai pour laisser le navigateur preparer le DOM
    await new Promise(r => setTimeout(r, 200));

    // Lancer l'impression
    iframe.contentWindow.focus();
    iframe.contentWindow.print();

    // Nettoyer l'iframe apres impression (5s pour laisser le navigateur terminer)
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      if (backdropBar) backdropBar.style.width = "100%";
      if (backdropStatus) backdropStatus.innerText = "Done !";
    }, 5000);

  } catch (err) {
    console.error("[PDF Export Error]", err);
    throw err;
  }
}

export async function exportColorizedEpub(file, opts) {
  if (!window.JSZip) throw new Error("JSZip non disponible.");
  const zip = await JSZip.loadAsync(file);
  const htmlFiles = [];

  zip.forEach((path, entry) => {
    if (path.endsWith('.html') || path.endsWith('.xhtml')) htmlFiles.push(entry);
  });

  for (const entry of htmlFiles) {
    const rawContent = await entry.async('string');
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawContent, 'application/xhtml+xml');
    applyAnnotationToDOM(doc.body, opts);

    const style = doc.createElement('style');
    style.innerHTML = `
      .syl-1 { color: ${opts.colorSyl1} !important; font-weight: 500; }
      .syl-2 { color: ${opts.colorSyl2} !important; font-weight: 500; }
      .digraph { text-decoration: underline; text-decoration-color: ${opts.colorDigraph}; text-decoration-thickness: 2px; }
      .silent { color: ${opts.colorSilent} !important; opacity: 0.6; }
    `;
    doc.head.appendChild(style);

    const serializer = new XMLSerializer();
    zip.file(entry.name, serializer.serializeToString(doc));
  }

  const outputBlob = await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
  const downloadUrl = URL.createObjectURL(outputBlob);
  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = `dys_${file.name}`;
  a.click();
  URL.revokeObjectURL(downloadUrl);
}
