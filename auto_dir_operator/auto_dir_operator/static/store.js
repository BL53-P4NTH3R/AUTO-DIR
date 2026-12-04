const DATABASE_NAME = "auto-dir-inspections";
const DATABASE_VERSION = 1;
const INSPECTIONS = "inspections";
const VIDEO_CHUNKS = "videoChunks";

let databasePromise;

function openDatabase() {
  if (!("indexedDB" in window)) {
    return Promise.reject(new Error("This browser does not support offline inspection storage"));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore(INSPECTIONS, { keyPath: "id" });
      database.createObjectStore(VIDEO_CHUNKS, {
        keyPath: ["inspectionId", "sequence"],
      });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open offline storage"));
    request.onblocked = () => reject(new Error("Offline storage upgrade is blocked by another tab"));
  });
  return databasePromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Offline storage request failed"));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Offline storage write failed"));
    transaction.onabort = () => reject(transaction.error || new Error("Offline storage write was aborted"));
  });
}

export async function saveInspection(inspection) {
  const database = await openDatabase();
  const transaction = database.transaction(INSPECTIONS, "readwrite");
  transaction.objectStore(INSPECTIONS).put(inspection);
  await transactionDone(transaction);
}

export async function listInspections() {
  const database = await openDatabase();
  const transaction = database.transaction(INSPECTIONS, "readonly");
  const inspections = await requestResult(transaction.objectStore(INSPECTIONS).getAll());
  return inspections.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function loadInspection(id) {
  const database = await openDatabase();
  const transaction = database.transaction(INSPECTIONS, "readonly");
  return requestResult(transaction.objectStore(INSPECTIONS).get(id));
}

export async function saveVideoChunk(inspectionId, sequence, blob) {
  const database = await openDatabase();
  const transaction = database.transaction(VIDEO_CHUNKS, "readwrite");
  transaction.objectStore(VIDEO_CHUNKS).put({ inspectionId, sequence, blob });
  await transactionDone(transaction);
}

export async function loadVideoChunks(inspectionId) {
  const database = await openDatabase();
  const transaction = database.transaction(VIDEO_CHUNKS, "readonly");
  const store = transaction.objectStore(VIDEO_CHUNKS);
  const range = IDBKeyRange.bound([inspectionId, 0], [inspectionId, Number.MAX_SAFE_INTEGER]);
  const chunks = await requestResult(store.getAll(range));
  return chunks.sort((a, b) => a.sequence - b.sequence).map((chunk) => chunk.blob);
}

export async function removeInspection(id) {
  const database = await openDatabase();
  const transaction = database.transaction([INSPECTIONS, VIDEO_CHUNKS], "readwrite");
  transaction.objectStore(INSPECTIONS).delete(id);
  const chunks = transaction.objectStore(VIDEO_CHUNKS);
  const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
  const cursorRequest = chunks.openKeyCursor(range);
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result;
    if (cursor) {
      chunks.delete(cursor.primaryKey);
      cursor.continue();
    }
  };
  await transactionDone(transaction);
}

