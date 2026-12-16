import { validateBaseline, type BaselineStore, type SyncBaseline } from "../../lib/local-files/directory-baseline";

const STORE = "pairs";
const CAPACITY = 32;

function open(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: "key" }).createIndex("updated", "updated");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法访问同步基线。"));
  });
}

// The compare-and-swap and the capacity check share a single transaction.
// Expiration only returns a pair to first-use rules, which cannot infer deletes.
export function syncBaselines(name = "cross-directory-sync-v1"): BaselineStore {
  const access = async (key: string, update?: { revision: string; entries: Map<string, string> }) => {
    const db = await open(name);
    try {
      return await new Promise<SyncBaseline>((resolve, reject) => {
        const tx = db.transaction(STORE, update ? "readwrite" : "readonly");
        const store = tx.objectStore(STORE);
        let result: SyncBaseline;
        let failure: unknown;
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure ?? tx.error ?? new Error("无法保存同步基线，请重新扫描。"));
        const request = store.get(key);
        request.onsuccess = () => {
          try {
            if (request.result !== undefined) validateBaseline(request.result, key);
            result = request.result ? { key, revision: request.result.revision, entries: request.result.entries }
              : { key, revision: "", entries: new Map() };
            if (!update) return;
            if (result.revision !== update.revision) throw new Error("同步基线已变化，请重新扫描。");
            result = { key, revision: crypto.randomUUID(), entries: update.entries };
            validateBaseline(result, key);
            store.put({ ...result, updated: Date.now() });
            const keys = store.index("updated").getAllKeys();
            keys.onsuccess = () => {
              const older = keys.result.filter(value => value !== key);
              for (const oldest of older.slice(0, Math.max(0, older.length + 1 - CAPACITY))) store.delete(oldest);
            };
          } catch (error) {
            failure = error;
            tx.abort();
          }
        };
      });
    } finally { db.close(); }
  };
  return {
    read: key => access(key),
    commit: (previous, entries) => access(previous.key, { revision: previous.revision, entries }),
  };
}
