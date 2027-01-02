import type { Subscription } from '@/app/types/auth';

/**
 * 一次向 WordPress 查多位會員的基本資料與方案（wp-mu-plugins/a4k-members-batch.php）。
 * 逐一呼叫 validate_session 會佔滿 WordPress 僅有的幾個 PHP worker，會員一多就逾時。
 */

export interface WpMember {
  user: { id: number; name?: string; email?: string; registered?: string | null };
  subscription: Subscription | null;
}

const BATCH_SIZE = 200; // 與外掛的 A4K_MEMBERS_BATCH_MAX 相同
const TIMEOUT_MS = 20_000; // Amplify 約 30 秒就會中斷請求

/** 回傳以 userId 為 key 的會員；查不到的帳號與非數字 ID 不會出現。WordPress 出錯時丟出例外。 */
export async function fetchWpMembers(userIds: string[]): Promise<Map<string, WpMember>> {
  const base = process.env.WP_API_BASE || process.env.NEXT_PUBLIC_WP_API_BASE || 'https://ai4kingdom.org/wp-json/custom/v1';
  const ids = [...new Set(userIds)].filter((id) => /^[1-9]\d*$/.test(id)).map(Number);
  const members = new Map<string, WpMember>();

  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const response = await fetch(`${base}/members`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-A4K-Service-Token': process.env.WP_SERVICE_TOKEN || '',
      },
      body: JSON.stringify({ userIds: ids.slice(i, i + BATCH_SIZE) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`WordPress 會員查詢失敗（${response.status}）`);

    const data = (await response.json()) as { members: WpMember[] };
    for (const member of data.members) members.set(String(member.user.id), member);
  }
  return members;
}
