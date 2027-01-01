import { SECRET } from './security.test.setup';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { beforeEach, mock, test } from 'node:test';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type OpenAI from 'openai';
import { ASSISTANT_IDS, SUNDAY_GUIDE_UNITS, VECTOR_STORE_IDS } from '@/app/config/constants';
import { ConversationAccessError, authorizeConversation, ensureConversation } from './openai/conversation';
import { canManageUpload, requireUploadTarget } from './identity/uploadPermission';
import { GET as getPermissions } from '@/app/api/admin/permissions/route';
import { GET as getUnits } from '@/app/api/admin/sunday-guide-units/route';
import { GET as listDocuments } from '@/app/api/sunday-guide/documents/route';
import { GET as listPublicDocuments } from '@/app/api/sunday-guide/public-documents/[unitId]/route';
import { POST as chat } from '@/app/api/chat/route';
import { POST as processDocument } from '@/app/api/sunday-guide/process-document/route';
import { POST as promoVideo } from '@/app/api/sunday-guide/promo-video/route';

let items: Record<string, unknown>[] = [];
let usedTokens = 0;
mock.method(DynamoDBDocumentClient.prototype, 'send', async (command: any) => {
  if (command.constructor.name === 'GetCommand') return { Item: { totalTokens: usedTokens } };
  const values = Object.values(command.input.ExpressionAttributeValues || {});
  if (values.some((v) => String(v).startsWith('__SYSTEM'))) return { Items: [] };
  return { Items: items };
});
const outbound = mock.method(globalThis, 'fetch', async () => { throw new Error('no network in tests'); });

beforeEach(() => { items = []; usedTokens = 0; outbound.mock.resetCalls(); });

function memberHeaders(userId: string) {
  const payload = Buffer.from(JSON.stringify({ t: 'm', uid: userId, exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url');
  const key = createHmac('sha256', SECRET).update('a4k-identity-v1').digest();
  return { 'x-a4k-auth': `${payload}.${createHmac('sha256', key).update(payload).digest('base64url')}` };
}
const get = (userId?: string) => new Request('http://localhost/api/x?allUsers=true', { headers: userId ? memberHeaders(userId) : {} });
const post = (body: unknown, userId?: string) => new Request('http://localhost/api/x', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(userId ? memberHeaders(userId) : {}) }, body: JSON.stringify(body),
});

test('a conversation can only be continued by its owner', async () => {
  const openai = { conversations: { retrieve: async () => ({ metadata: { userId: '42' } }) } } as unknown as OpenAI;
  await assert.rejects(ensureConversation(openai, 'conv_a', { userId: '43' }), ConversationAccessError);
  assert.equal((await ensureConversation(openai, 'conv_a', { userId: '42' })).conversationId, 'conv_a');
});

test('old or ownerless conversations need a stored record for the caller', async () => {
  const openai = { conversations: { retrieve: async () => ({ metadata: {} }) } } as unknown as OpenAI;
  for (const id of ['thread_a', 'conv_a']) {
    items = [];
    await assert.rejects(authorizeConversation(openai, id, '43'), ConversationAccessError);
    items = [{ UserId: '42' }];
    assert.equal((await authorizeConversation(openai, id, '42')).exists, true);
  }
});

test('every chat library used by the app is on the allowed list', () => {
  const allowed = Object.values(VECTOR_STORE_IDS);
  for (const unit of Object.values(SUNDAY_GUIDE_UNITS)) assert.ok(allowed.includes(unit.vectorStoreId));
});

test('chat refuses a library that is not one of ours', async () => {
  const res = await chat(post({ message: 'hi', config: { type: 'general', assistantId: ASSISTANT_IDS.GENERAL, vectorStoreId: 'vs_other' } }, '42'));
  assert.equal(res.status, 400);
  assert.equal(outbound.mock.callCount(), 0);
});

test('uploads must match the church they are sent to', async () => {
  const { agape, eastChristHome } = SUNDAY_GUIDE_UNITS;
  const status = async (userId: string | undefined, target: Parameters<typeof requireUploadTarget>[1]) => {
    const r = await requireUploadTarget(get(userId), target);
    return 'response' in r ? r.response.status : 200;
  };
  for (const [unitId, unit] of Object.entries({ agape, eastChristHome })) {
    assert.equal(await status('24', { unitId, assistantId: unit.assistantId, vectorStoreId: unit.vectorStoreId }), 200);
    assert.equal(await status('999', { unitId, assistantId: unit.assistantId, vectorStoreId: unit.vectorStoreId }), 403);
    assert.equal(await status(undefined, { unitId, assistantId: unit.assistantId, vectorStoreId: unit.vectorStoreId }), 401);
  }
  // 108 may upload to agape only: no writing into another church through a mismatched id
  assert.equal(await status('108', { unitId: 'agape', assistantId: agape.assistantId, vectorStoreId: eastChristHome.vectorStoreId }), 403);
  assert.equal(await status('999', { unitId: 'default', assistantId: agape.assistantId, vectorStoreId: agape.vectorStoreId }), 403);
  assert.equal(await status('24', { unitId: 'constructor' }), 400);
  const shared = SUNDAY_GUIDE_UNITS.default;
  assert.equal(await status('999', { assistantId: shared.assistantId, vectorStoreId: shared.vectorStoreId }), 200);
});

test('a shared-library sermon can only be reprocessed by its uploader or an admin', async () => {
  const member = (userId: string) => ({ kind: 'member' as const, id: userId, userId, plan: 'free' as const });
  assert.equal(await canManageUpload(member('42'), 'default', { uploadedBy: '42' }), true);
  assert.equal(await canManageUpload(member('43'), 'default', { uploadedBy: '42' }), false);
  assert.equal(await canManageUpload(member('1'), 'default', { uploadedBy: '42' }), true);
  assert.equal(await canManageUpload(member('24'), 'agape', { uploadedBy: '42' }), true);

  const { assistantId, vectorStoreId } = SUNDAY_GUIDE_UNITS.default;
  const body = { assistantId, vectorStoreId, fileName: 'a.pdf', fileId: 'file_a' };
  items = [{ fileId: 'file_a', uploadedBy: '42' }];
  assert.equal((await processDocument(post(body, '43'))).status, 404);
  items = [];
  assert.equal((await processDocument(post(body, '42'))).status, 404);
  assert.equal(outbound.mock.callCount(), 0);
});

test('the permission list shows other people only their own entry', async () => {
  const uploaders = async (userId?: string) => (await (await getPermissions(get(userId))).json()).data;
  assert.deepEqual((await uploaders()).uploadPermittedUsers, []);
  assert.deepEqual((await uploaders('24')).uploadPermittedUsers, ['24']);
  assert.deepEqual((await uploaders('24')).permissionGroups.ADMINS, []);
  assert.ok((await uploaders('1')).uploadPermittedUsers.length > 1);
});

test('the church uploader list stays public for the phone app', async () => {
  // The installed app asks without identity and shows its upload/delete buttons from this list.
  const { units } = (await (await getUnits()).json()).data;
  assert.ok(units.agape.allowedUploaders.includes('108'));
});

test('the public sermon list hides uploader and library ids', async () => {
  items = [
    { assistantId: ASSISTANT_IDS.AGAPE_CHURCH, vectorStoreId: 'vs_x', fileId: 'f1', userId: '42', fileName: 'a', Timestamp: '2026-01-01' },
    { assistantId: ASSISTANT_IDS.AGAPE_CHURCH, vectorStoreId: 'vs_x', fileId: 'f2', userId: '43', fileName: 'b', Timestamp: '2026-01-02' },
  ];
  const list = async (userId?: string) => (await (await listDocuments(get(userId))).json()).records;
  const seen = (rows: any[]) => rows.map((r) => [r.fileId, r.userId, r.vectorStoreId]);
  assert.deepEqual(seen(await list()), [['f2', '-', undefined], ['f1', '-', undefined]]);
  assert.deepEqual(seen(await list('42')), [['f2', '-', undefined], ['f1', '42', undefined]]);
  assert.deepEqual(seen(await list('1')), [['f2', '43', 'vs_x'], ['f1', '42', 'vs_x']]);
});

test('the cacheable article list only carries public fields', async () => {
  items = [
    { assistantId: 'a', vectorStoreId: 'vs_x', fileId: 'f1', userId: '42', fileName: 'new', summary: 's', Timestamp: '2026-01-02' },
    { assistantId: 'a', vectorStoreId: 'vs_x', fileId: 'f1', userId: '42', fileName: 'old', Timestamp: '2026-01-01' },
  ];
  const list = (unitId: string) => listPublicDocuments(new Request('https://app.test/'), { params: Promise.resolve({ unitId }) });
  const res = await list('agape');
  assert.match(res.headers.get('cache-control')!, /s-maxage=300/);
  assert.deepEqual((await res.json()).records, [{ fileId: 'f1', fileName: 'new', sermonTitle: null, createdAt: '2026-01-02' }]);

  items = [];
  assert.equal((await list('agape')).headers.get('cache-control'), 'no-store');
  assert.equal((await list('default')).status, 404);
});

test('video generation stops when the member has no credits left', async () => {
  usedTokens = Number.MAX_SAFE_INTEGER;
  assert.equal((await promoVideo(post({ provider: 'sora', segmentPrompt: 'x' }, '42'))).status, 402);
  assert.equal(outbound.mock.callCount(), 0);
});
