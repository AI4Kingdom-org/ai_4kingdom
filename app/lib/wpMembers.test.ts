import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchWpMembers } from './wpMembers';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function mockWp(missing: number[] = []) {
  const batches: number[][] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    const { userIds } = JSON.parse(String(init.body));
    batches.push(userIds);
    return Response.json({
      members: userIds.filter((id: number) => !missing.includes(id)).map((id: number) => ({ user: { id, name: `M${id}` }, subscription: null })),
    });
  }) as typeof fetch;
  return batches;
}

test('looks up every member in one request, skipping test accounts', async () => {
  const batches = mockWp([7]);
  const members = await fetchWpMembers(['1', '5', '5', '7', 'mock_user_id', '12abc', '0', '']);
  assert.deepEqual(batches, [[1, 5, 7]]);
  assert.deepEqual([...members.keys()], ['1', '5']);
  assert.equal(members.get('5')?.user.name, 'M5');
});

test('splits more members than one request allows', async () => {
  const batches = mockWp();
  const members = await fetchWpMembers(Array.from({ length: 450 }, (_, i) => String(i + 1)));
  assert.deepEqual(batches.map((b) => b.length), [200, 200, 50]);
  assert.equal(members.size, 450);
});

test('asks nothing when there is no member, and reports a WordPress failure', async () => {
  const batches = mockWp();
  assert.equal((await fetchWpMembers(['batch-script'])).size, 0);
  assert.equal(batches.length, 0);
  globalThis.fetch = (async () => new Response('', { status: 503 })) as typeof fetch;
  await assert.rejects(fetchWpMembers(['1']), /503/);
});
