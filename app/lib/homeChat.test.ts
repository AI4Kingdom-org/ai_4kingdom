import test from 'node:test';
import assert from 'node:assert/strict';
import { readNdjson } from './ndjson';
import { PAGES, classifierInput, parseCategory, systemPromptFor } from './routingAgent';

test('no text is lost wherever the network splits the reply', async () => {
  const parts = ['恩典', '是神', '白白', '的恩惠🙏', '。'];
  const bytes = new TextEncoder().encode(parts.map((content) => JSON.stringify({ content })).join('\n')); // 最後一行沒有換行
  for (let size = 1; size <= bytes.length; size++) {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
        c.close();
      },
    });
    let text = '';
    await readNdjson(body, (d) => { text += d.content; });
    assert.equal(text, parts.join(''), `chunk size ${size}`);
  }
});

test('the classifier sees earlier turns', () => {
  assert.match(classifierInput('那第二點呢？', [{ role: 'user', content: '什麼是恩典？' }]), /什麼是恩典[\s\S]*MESSAGE:\n那第二點呢/);
  assert.equal(classifierInput('你好', []), 'MESSAGE:\n你好');
});

test('unknown categories fall back to other', () => {
  assert.equal(parseCategory('{"category":"pastor_yuan"}'), 'pastor_yuan');
  for (const raw of ['{"category":"toString"}', '{"category":"x"}', 'not json', '{}', null]) assert.equal(parseCategory(raw), 'other');
});

test('each page prompt carries its own link and the general prompt lists them all', () => {
  for (const [key, page] of Object.entries(PAGES)) {
    assert.ok(systemPromptFor(key as keyof typeof PAGES).includes(page.url));
    assert.ok(systemPromptFor('other').includes(page.url));
  }
});
