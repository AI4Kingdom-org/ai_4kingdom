import './security.test.setup';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ASSISTANT_IDS, VECTOR_STORE_IDS } from '@/app/config/constants';
import { issueGuestToken } from './identity/server';
import { POST as chat } from '@/app/api/chat/route';

let events: Record<string, unknown>[] = [];
let sent: any = null;
mock.method(DynamoDBDocumentClient.prototype, 'send', async () => ({}));
mock.method(globalThis, 'fetch', async (url: any, init: any) => {
  if (String(url).endsWith('/conversations')) return Response.json({ id: 'conv_test' });
  sent = JSON.parse(init.body);
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
});
beforeEach(() => { events = []; sent = null; });

const text = (delta: string) => ({ type: 'response.output_text.delta', delta });
const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
const incomplete = (reason: string) => ({
  type: 'response.incomplete', response: { id: 'r', status: 'incomplete', incomplete_details: { reason }, usage },
});

async function ask(assistantId: string = ASSISTANT_IDS.ZHIMING_YUAN) {
  const res = await chat(new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-a4k-guest': issueGuestToken().token },
    body: JSON.stringify({
      message: '信仰的核心是什么？',
      config: { type: 'zhiming-yuan', assistantId, vectorStoreId: VECTOR_STORE_IDS.ZHIMING_YUAN, stream: true },
    }),
  }));
  assert.equal(res.status, 200);
  const out = (await res.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.slice(6)));
  return {
    names: out.map((e) => e.event),
    reply: out.filter((e) => e.event === 'thread.message.delta').map((e) => e.data.delta.content[0].text.value).join(''),
  };
}

test('sermon-template assistants answer briefly in chat; others are unchanged', async () => {
  events = [text('好'), { type: 'response.completed', response: { id: 'r', status: 'completed', usage } }];
  const { names, reply } = await ask();
  assert.equal(reply, '好');
  assert.ok(names.includes('thread.run.completed'));
  assert.equal(sent.max_output_tokens, 1000);
  assert.match(sent.instructions, /Sermon Prompt[\s\S]*【聊天回答方式】/);
  // 少了這句，模型會跳過講章直接回答（2027-01-01 上線後才發現）
  assert.match(sent.instructions, /先用 file_search 检索/);
  for (const id of [ASSISTANT_IDS.SUNDAY_GUIDE, ASSISTANT_IDS.AGAPE_CHURCH, ASSISTANT_IDS.EAST_CHRIST_HOME, ASSISTANT_IDS.CFSC_CHURCH]) {
    await ask(id);
    assert.equal(sent.max_output_tokens, 1000);
    assert.match(sent.instructions, /Sermon Prompt[\s\S]*【聊天回答方式】/);
  }

  await ask(ASSISTANT_IDS.JIAN_ZHU);
  assert.equal(sent.max_output_tokens, 2500);
  assert.doesNotMatch(sent.instructions, /【聊天回答方式】/);
});

test('an answer cut off by the length limit is kept and charged', async () => {
  events = [text('前半段'), incomplete('max_output_tokens')];
  const { names, reply } = await ask();
  assert.match(reply, /^前半段[\s\S]*继续/);
  assert.ok(names.includes('usage.recorded'));
  assert.ok(names.includes('thread.run.completed'));
  assert.ok(!names.includes('thread.run.failed'));
});

test('an empty or filtered answer is still reported as failed', async () => {
  events = [incomplete('max_output_tokens')];
  assert.ok((await ask()).names.includes('thread.run.failed'));
  events = [text('前半段'), incomplete('content_filter')];
  assert.ok((await ask()).names.includes('thread.run.failed'));
});
