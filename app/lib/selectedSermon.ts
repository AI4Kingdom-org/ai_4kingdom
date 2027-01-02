/**
 * 文檔列表目前選中的講章。
 *
 * 各單位頁面以前共用 localStorage 的 selectedFileId：同時開兩個教會頁面時，後開的會蓋掉先開的，
 * 先開那頁的對話就帶著別的教會的講章 ID，伺服器認不出來而改搜整庫，答成別篇。
 * 現在對話以「這個分頁畫面上選中的那一篇」為準；localStorage 依單位分開，只用來在下次開啟時還原。
 */

const SHARED_ID = 'selectedFileId'; // user-sunday-guide 仍讀取這兩個共用鍵
const SHARED_NAME = 'selectedFileName';

// 模組變數只存在於這個分頁，不會被其他分頁改動
let current: { unitId: string; fileId: string } | null = null;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // 瀏覽器封鎖儲存空間
  }
}

/** 記下這個分頁選中的講章（點選，或載入列表時的預設）。 */
export function rememberSermon(unitId: string, fileId: string, fileName: string): void {
  current = { unitId, fileId };
  try {
    localStorage.setItem(`${SHARED_ID}:${unitId}`, fileId);
    localStorage.setItem(SHARED_ID, fileId);
    localStorage.setItem(SHARED_NAME, fileName);
  } catch {
    // 無法儲存時，這個分頁的對話仍以 current 為準
  }
}

/** 上次在這個單位選中的講章，供載入列表時還原。 */
export function lastSermonId(unitId: string): string | null {
  return read(`${SHARED_ID}:${unitId}`) ?? read(SHARED_ID);
}

/** 對話要限縮的講章：優先用這個分頁選中的；列表與對話不在同一頁時（jian-zhu）用該單位上次選的。 */
export function sermonForChat(unitId: string): string | undefined {
  if (current?.unitId === unitId) return current.fileId;
  return read(`${SHARED_ID}:${unitId}`) ?? undefined;
}
