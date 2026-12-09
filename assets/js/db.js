const DB_NAME = "DysReaderLibraryDB";
const DB_VERSION = 3; 
let db = null;

export function initIndexedDB() {
  return new Promise((resolve, reject) => {
    const safetyTimeout = setTimeout(() => {
      console.warn("⚠️ IndexedDB est bloquée ou lente. Démarrage de l'application en mode mémoire.");
      resolve(null);
    }, 800);

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onblocked = () => {
      clearTimeout(safetyTimeout);
      console.warn("⚠️ Ouverture de la base bloquée par une autre connexion locale.");
      resolve(null);
    };

    request.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains("books")) {
        database.createObjectStore("books", { keyPath: "id" });
      }
    };

    request.onsuccess = (e) => {
      clearTimeout(safetyTimeout);
      db = e.target.result;
      resolve(db);
    };

    request.onerror = (e) => {
      clearTimeout(safetyTimeout);
      reject(e.target.error);
    };
  });
}

export function saveBookToLocalDb(id, name, title, arrayBuffer, lastPosition = null) {
  if (!db) return Promise.reject("Base de données non initialisée");
  try {
    const transaction = db.transaction(["books"], "readwrite");
    const store = transaction.objectStore("books");
    const bookRecord = {
      id,
      name,
      title,
      data: arrayBuffer,
      lastPosition,
      savedAt: Date.now()
    };
    return new Promise((resolve, reject) => {
      const request = store.put(bookRecord);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.warn("Échec d'écriture IndexedDB, bascule sur le chargement mémoire direct", err);
    return Promise.reject(err);
  }
}

export function updateBookBookmark(id, position) {
  if (!db || !id) return;
  try {
    const transaction = db.transaction(["books"], "readwrite");
    const store = transaction.objectStore("books");
    const getRequest = store.get(id);
    getRequest.onsuccess = () => {
      const record = getRequest.result;
      if (record) {
        record.lastPosition = position;
        store.put(record);
      }
    };
  } catch (err) {
    console.warn("Impossible de sauvegarder le marque-page en local", err);
  }
}

export function getBookFromLocalDb(id) {
  if (!db) return Promise.reject("Base de données non initialisée");
  try {
    const transaction = db.transaction(["books"], "readonly");
    const store = transaction.objectStore("books");
    return new Promise((resolve, reject) => {
      const request = store.get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    return Promise.reject(err);
  }
}

export function deleteBookFromLocalDb(id) {
  if (!db) return Promise.reject("Base de données non initialisée");
  try {
    const transaction = db.transaction(["books"], "readwrite");
    const store = transaction.objectStore("books");
    return new Promise((resolve, reject) => {
      const request = store.delete(id);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    return Promise.reject(err);
  }
}

export function getIndexedDbInstance() {
  return db;
}