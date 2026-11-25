const STORE = 'records';

export function idbAdapter(name = 'raf', factory = indexedDB) {
  let connection;

  function open() {
    if (!connection) {
      connection = new Promise((resolve, reject) => {
        const request = factory.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = db.onclose = () => {
            db.close();
            connection = undefined;
          };
          resolve(db);
        };
      }).catch(error => {
        connection = undefined;
        throw error;
      });
    }
    return connection;
  }

  async function transact(mode, action) {
    const db = await open();
    const tx = mode === 'readwrite'
      ? db.transaction(STORE, mode, {durability: 'strict'})
      : db.transaction(STORE, mode);
    return new Promise((resolve, reject) => {
      let result;
      let failure;
      tx.oncomplete = () => resolve(result);
      tx.onerror = event => { failure ??= event.target.error; };
      tx.onabort = () => reject(failure ?? tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
      try {
        action(tx.objectStore(STORE), value => { result = value; });
      } catch (error) {
        failure = error;
        tx.abort();
      }
    });
  }

  return {
    load() {
      return transact('readonly', (store, finish) => {
        const records = Object.create(null);
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry) return finish(records);
          records[entry.key] = entry.value;
          entry.continue();
        };
      });
    },
    commit({puts, deletes}) {
      return transact('readwrite', store => {
        for (const [key, value] of Object.entries(puts)) store.put(value, key);
        for (const key of deletes) store.delete(key);
      });
    }
  };
}
