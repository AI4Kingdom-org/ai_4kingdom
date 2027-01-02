import { NextResponse } from 'next/server';
import { ARTICLE_UNITS, listArticles } from '@/app/lib/sunday-guide/articleList';

// 教會／牧者頁的公開講章列表。回應對所有人都相同，才能讓 CDN 快取：
// 這裡不可讀取身分，也不可回傳上傳者等欄位。需要身分的列表請用 ../../documents。
// 單位放在路徑而不是 query，避免 CDN 忽略 query 時把別的教會的列表送出去。
export const dynamic = 'force-dynamic';

const CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600';

export async function GET(_request: Request, { params }: { params: Promise<{ unitId: string }> }) {
  const { unitId } = await params;
  if (!ARTICLE_UNITS.includes(unitId)) {
    return NextResponse.json({ success: false, error: '不支援的單位' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  try {
    const records = await listArticles(unitId);
    return NextResponse.json(
      { success: true, records },
      // 空列表多半是異常，不快取
      { headers: { 'Cache-Control': records.length ? CACHE_CONTROL : 'no-store' } },
    );
  } catch (error) {
    console.error('獲取公開文件列表錯誤:', error);
    return NextResponse.json({ success: false, error: '獲取文件記錄失敗' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
