import { readLibraryBackup } from "./backup-preview";

self.onmessage = async (event: MessageEvent<File>) => {
  try {
    self.postMessage({ preview: await readLibraryBackup(event.data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : "无法读取备份。" });
  }
};
