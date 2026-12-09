import { saveBookToLocalDb, getBookFromLocalDb, deleteBookFromLocalDb, getIndexedDbInstance } from './db.js';

let libraryCallbacks = {};

export function initLibraryCallbacks(callbacks = {}) {
  libraryCallbacks = callbacks;
}

export function loadBookShelf() {
  const db = getIndexedDbInstance();
  if (!db) return;
  const transaction = db.transaction(["books"], "readonly");
  const store = transaction.objectStore("books");
  const shelfContainer = document.getElementById("bookShelf");
  if (!shelfContainer) return;
  shelfContainer.innerHTML = "";

  store.openCursor().onsuccess = (event) => {
    const cursor = event.target.result;
    if (cursor) {
      const record = cursor.value;
      const item = document.createElement("div");
      item.className = "shelf-item";
      
      const titleSpan = document.createElement("span");
      titleSpan.className = "shelf-item-title";
      
      let cleanTitle = record.title || record.name;
      cleanTitle = cleanTitle.replace(/\.epub$/i, '');
      
      if (record.id === "petit_prince_demo_999" && !cleanTitle.includes("-")) {
        cleanTitle = "Le Petit Prince - Antoine de Saint-Exupéry";
      }
      
      titleSpan.textContent = cleanTitle;
      titleSpan.title = cleanTitle;
      titleSpan.addEventListener("click", () => {
        if (libraryCallbacks.loadLocalBook) libraryCallbacks.loadLocalBook(record.id);
      });
      
      const delBtn = document.createElement("button");
      delBtn.className = "shelf-item-delete";
      delBtn.innerHTML = "🗑";
      delBtn.title = "Supprimer de la bibliothèque";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (confirm("Supprimer ce livre de la bibliothèque locale ?")) {
          deleteBookFromLocalDb(record.id).then(() => {
            loadBookShelf();
            if (libraryCallbacks.onBookDeleted) libraryCallbacks.onBookDeleted(record.id);
          });
        }
      });
      
      item.appendChild(titleSpan);
      item.appendChild(delBtn);
      shelfContainer.appendChild(item);
      
      cursor.continue();
    } else if (shelfContainer.children.length === 0) {
      shelfContainer.innerHTML = `<div style="padding: 12px; font-size: 0.8rem; color: var(--text-muted); text-align: center;">Aucun livre enregistré. Glissez-en un à gauche !</div>`;
    }
  };
}

export function initFileLoader() {
  const fileInput = document.getElementById('fileInput');
  const uploadLabel = document.querySelector('.upload');

  function handleFile(file) {
    if (!file) return;
    
    const bookTitleEl = document.getElementById('readerBookTitle');
    if (bookTitleEl) bookTitleEl.textContent = "Ouverture...";

    const reader = new FileReader();
    reader.onload = function(evt) {
      const arrayBuffer = evt.target.result;
      const id = file.name.replace(/\s+/g, '_') + '_' + file.size;

      saveBookToLocalDb(id, file.name, file.name, arrayBuffer)
        .then(() => {
          loadBookShelf();
          if (libraryCallbacks.loadLocalBook) libraryCallbacks.loadLocalBook(id);
        })
        .catch(() => {
          if (libraryCallbacks.loadBookFromArrayBuffer) libraryCallbacks.loadBookFromArrayBuffer(arrayBuffer, file.name);
        });
    };
    reader.readAsArrayBuffer(file);
  }

  if (fileInput) {
    fileInput.addEventListener('change', (e) => {
      handleFile(e.target.files[0]);
    });
  }

  if (uploadLabel) {
    ['dragenter', 'dragover'].forEach(eventName => {
      uploadLabel.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadLabel.style.borderColor = 'var(--primary-color)';
        uploadLabel.style.backgroundColor = 'var(--primary-bg-light)';
      }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
      uploadLabel.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadLabel.style.borderColor = 'var(--border-color)';
        uploadLabel.style.backgroundColor = 'var(--bg-color)';
      }, false);
    });

    uploadLabel.addEventListener('drop', (e) => {
      const dt = e.dataTransfer;
      const files = dt.files;
      if (files && files.length > 0) {
        handleFile(files[0]);
      }
    }, false);
  }
}