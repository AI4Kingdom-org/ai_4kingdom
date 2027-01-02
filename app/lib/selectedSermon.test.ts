import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// 兩個分頁：各自的模組實例，共用同一份 localStorage
const load = createRequire(__filename);
function openTab(): typeof import('./selectedSermon') {
  const path = load.resolve('./selectedSermon');
  delete load.cache[path];
  return load(path);
}

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
});

test('another church opened in a second tab does not change the first tab\'s sermon', () => {
  const a = openTab();
  const b = openTab();
  a.rememberSermon('zhiming-yuan', 'file-090', '090');
  b.rememberSermon('agape', 'file-agape', 'agape');
  assert.equal(a.sermonForChat('zhiming-yuan'), 'file-090');
  assert.equal(b.sermonForChat('agape'), 'file-agape');
  assert.equal(openTab().lastSermonId('zhiming-yuan'), 'file-090');
});

test('two tabs of the same church keep their own sermon', () => {
  const a = openTab();
  const b = openTab();
  a.rememberSermon('agape', 'file-1', '1');
  b.rememberSermon('agape', 'file-2', '2');
  assert.equal(a.sermonForChat('agape'), 'file-1');
  a.rememberSermon('agape', 'file-3', '3');
  assert.equal(a.sermonForChat('agape'), 'file-3');
  assert.equal(b.sermonForChat('agape'), 'file-2');
});

test('a chat on a separate page uses its own unit, never another one\'s sermon', () => {
  openTab().rememberSermon('jianZhu', 'file-jz', 'jz');
  openTab().rememberSermon('agape', 'file-agape', 'agape');
  assert.equal(openTab().sermonForChat('jianZhu'), 'file-jz');
  assert.equal(openTab().sermonForChat('cfscChurch'), undefined);
});

test('still works when the browser blocks storage', () => {
  (globalThis as any).localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const a = openTab();
  a.rememberSermon('agape', 'file-1', '1');
  assert.equal(a.sermonForChat('agape'), 'file-1');
  assert.equal(a.lastSermonId('agape'), null);
});

test('search scope goes back to the article when another one is picked', () => {
  const a = openTab();
  assert.equal(a.searchScopeForChat('agape'), 'all'); // 還沒選任何一篇
  a.rememberSermon('agape', 'file-1', '1');
  assert.equal(a.searchScopeForChat('agape'), 'article');
  a.setSearchScope('all');
  a.rememberSermon('agape', 'file-1', '1'); // 列表重新載入，仍是同一篇
  assert.equal(a.searchScopeForChat('agape'), 'all');
  a.rememberSermon('agape', 'file-2', '2');
  assert.equal(a.searchScopeForChat('agape'), 'article');
  assert.equal(a.sermonNameForChat('agape'), '2');
});
