import { NextResponse } from 'next/server';
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand, type ScanCommandOutput } from "@aws-sdk/lib-dynamodb";
import { getDynamoDBConfig } from "@/app/utils/dynamodb";
import type { Subscription } from '@/app/types/auth';
import { TOKEN_LIMITS, TOKEN_TO_CREDIT_RATIO } from '@/app/config/plans';
import { isNonMemberUsageKey } from '@/app/lib/credits';
import { requireAdmin } from '@/app/lib/identity/admin';
import { fetchWpMembers } from '@/app/lib/wpMembers';

const DEFAULT_SUBSCRIPTION: Subscription = {
  status: 'active',
  type: 'free',
  expiry: null,
  plan_id: null,
  roles: ['free_member']
};

// 獲取所有用戶的 token 使用情況
export async function GET(request: Request) {
  // 管理用端點：僅限管理員或帶 service token 的內部呼叫（見 app/lib/identity/admin.ts）
  const auth = await requireAdmin(request);
  if ('response' in auth) return auth.response;

  try {
    // 獲取當前年月
    const now = new Date();
    const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    
    // 連接 DynamoDB
    const config = await getDynamoDBConfig();
    const client = new DynamoDBClient(config);
    const docClient = DynamoDBDocumentClient.from(client);
    
    // 掃描一次 MonthlyTokenUsage：取得所有用戶 ID 與當月使用量
    const allRows: Record<string, any>[] = [];
    let lastKey: Record<string, any> | undefined;
    do {
      const page: ScanCommandOutput = await docClient.send(new ScanCommand({
        TableName: "MonthlyTokenUsage",
        ExclusiveStartKey: lastKey
      }));
      allRows.push(...(page.Items || []));
      lastKey = page.LastEvaluatedKey;
    } while (lastKey);
    const monthlyUsageData = allRows.filter(item => item.YearMonth === yearMonth);

    // 訪客試用與系統計數列不是會員，排除
    const allUserIds = [...new Set(allRows.map(item => String(item.UserId)))]
      .filter(id => !isNonMemberUsageKey(id));
    
    console.log('[DEBUG] 找到的所有用戶 ID:', allUserIds);
    console.log('[DEBUG] 當月有使用記錄的用戶:', monthlyUsageData.map(item => item.UserId));
    
    const members = await fetchWpMembers(allUserIds);

    // 為每個找到的用戶 ID 創建使用記錄（包括本月沒有使用的用戶）
    const enrichedUsageData = allUserIds.map((userId) => {
      // 查找該用戶的當月使用記錄
      const userMonthlyData = monthlyUsageData.find(item => item.UserId === userId);
      
      const member = members.get(userId);
      const subscription = member?.subscription ?? DEFAULT_SUBSCRIPTION;
      const subscriptionType = subscription.type.toLowerCase();
      const tokenLimit = TOKEN_LIMITS[subscriptionType as keyof typeof TOKEN_LIMITS] || TOKEN_LIMITS.free;
      
      // 如果用戶有當月使用記錄，使用實際數據；否則使用默認值（0使用量）
      const totalTokens = userMonthlyData?.totalTokens || 0;
      const promptTokens = userMonthlyData?.promptTokens || 0;
      const completionTokens = userMonthlyData?.completionTokens || 0;
      const retrievalTokens = userMonthlyData?.retrievalTokens || 0;
      const lastUpdated = userMonthlyData?.lastUpdated || new Date().toISOString();
      
      // 根據用戶訂閱類型計算 token 額度
      return {
        userId,
        userName: member?.user.name || null,
        email: member?.user.email || null,
        registeredAt: member?.user.registered || null,
        totalTokens,
        promptTokens,
        completionTokens,
        retrievalTokens,
        yearMonth,
        lastUpdated,
        subscription: subscriptionType,
        subscriptionExpiry: subscription.expiry || null,
        remainingTokens: Math.max(0, tokenLimit - totalTokens),
        totalCredits: Math.floor(tokenLimit / TOKEN_TO_CREDIT_RATIO),
        remainingCredits: Math.floor(Math.max(0, tokenLimit - totalTokens) / TOKEN_TO_CREDIT_RATIO)
      };
    });
    
    return NextResponse.json({
      success: true,
      usage: enrichedUsageData,
      yearMonth
    });
  } catch (error) {
    console.error('[ERROR] 獲取所有用戶 token 使用情況失敗:', error);
    return NextResponse.json({
      error: '獲取用戶使用情況失敗',
      details: error instanceof Error ? error.message : '未知錯誤'
    }, { status: 500 });
  }
}
