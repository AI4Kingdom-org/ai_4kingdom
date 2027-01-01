import { NextResponse } from 'next/server';
import { QueryCommand, type QueryCommandOutput } from '@aws-sdk/lib-dynamodb';
import { createDynamoDBClient } from '@/app/utils/dynamodb';
import { ASSISTANT_IDS } from '@/app/config/constants';

// 耶穌頌頁的公開文章列表。回應對所有人都相同，才能讓 CDN 快取：
// 這裡不可讀取身分，也不可回傳上傳者等欄位。需要身分的列表請用 ../documents。
export const dynamic = 'force-dynamic';

const UNIT_ID = 'zhiming-yuan';
const CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600';

export async function GET() {
  try {
    const doc = await createDynamoDBClient();
    const records: { fileId: string; fileName: string; createdAt: string }[] = [];
    let lastKey: QueryCommandOutput['LastEvaluatedKey'];
    do {
      // 本單位的記錄都寫在 SUNDAY_GUIDE 分區，以 unitId 區分
      const res = await doc.send(new QueryCommand({
        TableName: process.env.NEXT_PUBLIC_SUNDAY_GUIDE_TABLE || 'SundayGuide',
        KeyConditionExpression: 'assistantId = :aid',
        FilterExpression: 'unitId = :unit',
        ProjectionExpression: 'fileId, fileName, #ts',
        ExpressionAttributeNames: { '#ts': 'Timestamp' },
        ExpressionAttributeValues: { ':aid': ASSISTANT_IDS.SUNDAY_GUIDE, ':unit': UNIT_ID },
        ScanIndexForward: false,
        ExclusiveStartKey: lastKey,
      }));
      for (const item of res.Items || []) {
        if (item.fileId) records.push({ fileId: item.fileId, fileName: item.fileName || '未命名文件', createdAt: item.Timestamp });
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
