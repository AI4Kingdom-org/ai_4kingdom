/**
 * 文檔列表目前選中的講章。
 *
 * 各單位頁面以前共用 localStorage 的 selectedFileId：同時開兩個教會頁面時，後開的會蓋掉先開的，
 * 先開那頁的對話就帶著別的教會的講章 ID，伺服器認不出來而改搜整庫，答成別篇。
 * 現在對話以「這個分頁畫面上選中的那一篇」為準；localStorage 依單位分開，只用來在下次開啟時還原。
 */

const SHARED_ID = 'selectedFileId'; // user-sunday-guide 仍讀取這兩個共用鍵
const SHARED_NAME = 'selectedFileName';

export type SearchScope = 'article' | 'all';

// 模組變數只存在於這個分頁，不會被其他分頁改動
let current: { unitId: string; fileId: string; fileName: string } | null = null;
let scope: SearchScope = 'article';
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // 瀏覽器封鎖儲存空間
  }
}

/** 記下這個分頁選中的講章（點選，或載入列表時的預設）。換了一篇就回到只問這一篇。 */
export function rememberSermon(unitId: string, fileId: string, fileName: string): void {
  if (current && current.fileId !== fileId) scope = 'article';
  current = { unitId, fileId, fileName };
  try {
    localStorage.setItem(`${SHARED_ID}:${unitId}`, fileId);
    localStorage.setItem(`${SHARED_NAME}:${unitId}`, fileName);
    localStorage.setItem(SHARED_ID, fileId);
    localStorage.setItem(SHARED_NAME, fileName);
  } catch {
    // 無法儲存時，這個分頁的對話仍以 current 為準
  }
  notify();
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

export function sermonNameForChat(unitId: string): string {
  if (current?.unitId === unitId) return current.fileName;
  return read(`${SHARED_NAME}:${unitId}`) ?? '';
}

export function setSearchScope(next: SearchScope): void {
  scope = next;
  notify();
}

/** 對話的搜尋範圍；沒有選中任何一篇時只能搜尋全部。 */
export function searchScopeForChat(unitId: string): SearchScope {
  return sermonForChat(unitId) ? scope : 'all';
}

export function subscribeSermon(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener); // jian-zhu：在另一個分頁的列表選了別篇
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}
