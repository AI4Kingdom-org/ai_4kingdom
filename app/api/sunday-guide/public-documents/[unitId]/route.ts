import { NextResponse } from 'next/server';
import { QueryCommand, type QueryCommandOutput } from '@aws-sdk/lib-dynamodb';
import { createDynamoDBClient } from '@/app/utils/dynamodb';
import { findUnitByAssistantId, getSundayGuideUnitConfig } from '@/app/config/constants';

// 教會／牧者頁的公開講章列表。回應對所有人都相同，才能讓 CDN 快取：
// 這裡不可讀取身分，也不可回傳上傳者等欄位。需要身分的列表請用 ../../documents。
// 單位放在路徑而不是 query，避免 CDN 忽略 query 時把別的教會的列表送出去。
export const dynamic = 'force-dynamic';

const PUBLIC_UNITS = ['agape', 'eastChristHome', 'cfscChurch', 'chinesePastorNetwork', 'jianZhu', 'zhiming-yuan'];
const CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600';

interface PublicRecord {
  fileId: string;
  fileName: string;
  sermonTitle: string | null;
  createdAt: string;
}

export async function GET(_request: Request, { params }: { params: Promise<{ unitId: string }> }) {
  const { unitId } = await params;
  if (!PUBLIC_UNITS.includes(unitId)) {
    return NextResponse.json({ success: false, error: '不支援的單位' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  try {
    const doc = await createDynamoDBClient();
    const { assistantId } = getSundayGuideUnitConfig(unitId);
    // 舊記錄沒有 unitId：與 ../../documents 相同，以 assistantId 判斷所屬單位
    const includeUntagged = findUnitByAssistantId(assistantId) === unitId;
    const records: PublicRecord[] = [];
    let lastKey: QueryCommandOutput['LastEvaluatedKey'];
    do {
      const res = await doc.send(new QueryCommand({
        TableName: process.env.NEXT_PUBLIC_SUNDAY_GUIDE_TABLE || 'SundayGuide',
        KeyConditionExpression: 'assistantId = :aid',
        FilterExpression: includeUntagged ? '(unitId = :unit OR attribute_not_exists(unitId))' : 'unitId = :unit',
        ProjectionExpression: 'fileId, fileName, sermonTitle, #ts',
        ExpressionAttributeNames: { '#ts': 'Timestamp' },
        ExpressionAttributeValues: { ':aid': assistantId, ':unit': unitId },
        ScanIndexForward: false,
        ExclusiveStartKey: lastKey,
      }));
      for (const item of res.Items || []) {
        if (!item.fileId) continue;
        records.push({
          fileId: item.fileId,
          fileName: item.fileName || '未命名文件',
          sermonTitle: item.sermonTitle || null,
          createdAt: item.Timestamp,
        });
      }
      lastKey = res.LastEvaluatedKey;
    } while (lastKey);

    // 同一個 fileId 可能因重試有多筆；已由新到舊排序，保留最新一筆
    const seen = new Set<string>();
    const unique = records.filter((r) => !seen.has(r.fileId) && !!seen.add(r.fileId));
    return NextResponse.json(
      { success: true, records: unique },
      // 空列表多半是異常，不快取
      { headers: { 'Cache-Control': unique.length ? CACHE_CONTROL : 'no-store' } },
    );
  } catch (error) {
    console.error('獲取公開文件列表錯誤:', error);
    return NextResponse.json({ success: false, error: '獲取文件記錄失敗' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
