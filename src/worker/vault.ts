import type { Audit } from "../diff/shield";
export async function vault(
  id: string,
  value?: Audit | null,
): Promise<Audit | undefined> {
  if (!/^bd_sess_[a-f0-9]{32}$/.test(id)) throw Error("Invalid session");
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("bd-local", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("findings");
    open.onerror = () => reject(Error("Browser storage unavailable."));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(
        "findings",
        value === undefined ? "readonly" : "readwrite",
      );
      const s = tx.objectStore("findings");
      const op =
        value === null ? s.delete(id) : value ? s.put(value, id) : s.get(id);
      tx.oncomplete = () => {
        db.close();
        resolve(value === undefined ? op.result : undefined);
      };
      tx.onabort = () => {
        db.close();
        reject(Error("Cannot save this audit locally."));
      };
    };
  });
}
