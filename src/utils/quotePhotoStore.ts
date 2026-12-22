/**
 * Fotos de un presupuesto que aún no se ha enviado. Viven en este dispositivo (IndexedDB) para que no se
 * pierdan al recargar o al iniciar sesión; la reserva a medias solo guarda sus identificadores. Se suben al
 * enviar la solicitud y entonces se borran de aquí. Sin IndexedDB (navegación privada), solo en memoria.
 */
const DB_NAME = 'garser-quote-photos';
const STORE = 'photos';
const memory = new Map<string, Blob>();

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no_indexed_db')); return; }
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore(STORE); };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export async function saveQuotePhoto(id: string, photo: Blob): Promise<void> {
  memory.set(id, photo);
  await run('readwrite', (store) => store.put(photo, id)).catch(() => undefined);
}

export async function readQuotePhoto(id: string): Promise<Blob | null> {
  const held = memory.get(id);
  if (held) return held;
  const stored = await run<unknown>('readonly', (store) => store.get(id)).catch(() => undefined);
  if (!(stored instanceof Blob)) return null;
  memory.set(id, stored);
  return stored;
}

export async function deleteQuotePhoto(id: string): Promise<void> {
  memory.delete(id);
  await run('readwrite', (store) => store.delete(id)).catch(() => undefined);
}

/** Al enviar la solicitud o abandonar la reserva. */
export async function clearQuotePhotos(): Promise<void> {
  memory.clear();
  await run('readwrite', (store) => store.clear()).catch(() => undefined);
}
