import { NextResponse } from 'next/server';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createDynamoDBClient } from '@/app/utils/dynamodb';
import { runProcessDocument } from '@/app/lib/sunday-guide/processDocument';
import { isInternalRequest } from '@/app/lib/identity/server';
import { canManageUpload, requireUploadTarget } from '@/app/lib/identity/uploadPermission';

export const maxDuration = 300;

/** 找出上傳時寫入的記錄（最新一筆）。剛上傳就會呼叫，故用強一致讀取。 */
async function findUpload(assistantId: string, vectorStoreId: string, fileName: string, fileId?: string) {
  const client = await createDynamoDBClient();
  let lastKey: Record<string, any> | undefined;
  do {
    const result = await client.send(new QueryCommand({
      TableName: process.env.NEXT_PUBLIC_SUNDAY_GUIDE_TABLE || 'SundayGuide',
      KeyConditionExpression: 'assistantId = :aid',
      FilterExpression: 'vectorStoreId = :vs AND fileName = :name' + (fileId ? ' AND fileId = :fid' : ''),
      ExpressionAttributeValues: {
        ':aid': assistantId, ':vs': vectorStoreId, ':name': fileName, ...(fileId ? { ':fid': fileId } : {}),
      },
      ScanIndexForward: false,
      ConsistentRead: true,
      ExclusiveStartKey: lastKey,
    }));
    const record = result.Items?.find((item) => item.fileId);
    if (record) return record;
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return null;
}

/**
 * 觸發講章內容生成（summary / devotional / bibleStudy）。
 *
 * 生產環境（有設 YOUTUBE_WORKER_URL）：轉交 Fly.io worker 背景執行後立即回 202。
 * Amplify 會在 28 秒回應逾時後凍結 Lambda，若在此處執行，生成只會在其他請求剛好
 * 打到同一個容器時才前進，常常跑完也寫不回 DynamoDB（2026-09 講章「處理逾時」事件）。
 *
 * 前端一律輪詢 /api/sunday-guide/check-result 取得結果，兩種模式對呼叫端完全相同。
 * 本機開發未設 worker 時，於此同步執行（Next dev 不會凍結）。
 */
export async function POST(request: Request) {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: '請求格式錯誤' }, { status: 400 });
  }

  const { assistantId, vectorStoreId, fileName } = body || {};
  let { userId, fileId, unitId } = body || {};
  console.log('[DEBUG] 處理文件請求:', { assistantId, vectorStoreId, fileName });

  if (!assistantId || !vectorStoreId || !fileName) {
    return NextResponse.json(
      { error: '缺少必要參數', details: { assistantId, vectorStoreId, fileName } },
      { status: 400 }
    );
  }

  // 內部呼叫（documents 上傳後觸發）沿用其傳入的資料；前端直接呼叫時，
  // 目標必須屬於該單位，且只能處理已上傳、自己有權管理的檔案（避免覆寫別人的講章內容）
  if (!isInternalRequest(request)) {
    const auth = await requireUploadTarget(request, { unitId, assistantId, vectorStoreId });
    if ('response' in auth) return auth.response;
    const record = await findUpload(assistantId, vectorStoreId, fileName, fileId);
    if (!record || !(await canManageUpload(auth.identity, auth.unitId, record))) {
      return NextResponse.json({ error: '找不到文件' }, { status: 404 });
    }
    fileId = record.fileId;
    // 未指定單位的共用版維持 undefined，與原本的處理流程一致
    unitId = unitId || (auth.unitId === 'default' ? undefined : auth.unitId);
    userId = auth.identity.userId;
  }

  const job = {
    assistantId,
    vectorStoreId,
    fileName,
    fileId: fileId || undefined,
    userId: userId ? String(userId) : undefined,
    unitId: unitId || undefined,
  };

  const workerUrl = process.env.YOUTUBE_WORKER_URL;
  if (workerUrl) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (process.env.YOUTUBE_WORKER_SECRET) headers['x-worker-secret'] = process.env.YOUTUBE_WORKER_SECRET;
      const workerRes = await fetch(`${workerUrl}/api/sunday-guide/process-document`, {
        method: 'POST',
        headers,
        body: JSON.stringify(job),
        // worker 收到即回 202；含 Fly 機器冷啟動仍遠低於 Amplify 的 28 秒上限
        signal: AbortSignal.timeout(20_000),
      });
      if (workerRes.ok) {
        console.log(`[process-document] 已交由 worker 處理: ${fileName} (HTTP ${workerRes.status})`);
        return NextResponse.json({ success: true, queued: true, message: '文件處理已開始' }, { status: 202 });
      }
      const text = await workerRes.text().catch(() => '');
      console.error(`[process-document] worker 拒絕請求 HTTP ${workerRes.status}: ${text.slice(0, 200)}，改在本地執行`);
    } catch (e: any) {
      console.error(`[process-document] 無法連線 worker（${e?.message}），改在本地執行`);
    }
  }

  // 本機開發、或 worker 無法接手時的後備（在 Amplify 上可能被凍結，見上方說明）
  const ok = await runProcessDocument(job);
  return NextResponse.json({ success: ok, message: ok ? '文件處理完成' : '文件處理失敗' });
}
