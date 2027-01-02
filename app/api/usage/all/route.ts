import { NextResponse } from 'next/server';
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { getDynamoDBConfig } from "@/app/utils/dynamodb";
import type { Subscription } from '@/app/types/auth';
import { TOKEN_LIMITS, TOKEN_TO_CREDIT_RATIO } from '@/app/config/plans';
import { isNonMemberUsageKey } from '@/app/lib/credits';
import { requireAdmin } from '@/app/lib/identity/admin';

interface UserProfile {
  name: string | null;
  email: string | null;
  registered: string | null;
}

interface UserLookup {
  subscription: Subscription;
  profile: UserProfile;
}

const EMPTY_PROFILE: UserProfile = { name: null, email: null, registered: null };

// 獲取用戶訂閱信息與基本資料（名稱、email、註冊日期）
async function getUserLookup(userId: string): Promise<UserLookup> {
  const data = await fetchUserFromWp(userId);
  return {
    subscription: data?.subscription ?? DEFAULT_SUBSCRIPTION,
    profile: data?.user
      ? {
          name: data.user.name || null,
          email: data.user.email || null,
          registered: data.user.registered || null
        }
      : EMPTY_PROFILE
  };
}

const DEFAULT_SUBSCRIPTION: Subscription = {
  status: 'active',
  type: 'free',
  expiry: null,
  plan_id: null,
  roles: ['free_member']
};

async function fetchUserFromWp(
  userId: string
): Promise<{ subscription?: Subscription; user?: { name?: string; email?: string; registered?: string | null } } | null> {
  try {
    // 移除 credentials: 'include'，因為在伺服器端 API 中沒有瀏覽器 cookies
    const response = await fetch(
      `${process.env.WP_API_BASE || process.env.NEXT_PUBLIC_WP_API_BASE || 'https://ai4kingdom.org/wp-json/custom/v1'}/validate_session`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // 伺服器對伺服器查詢他人方案需帶 service token，WP 端才會受理 userId。
          ...(process.env.WP_SERVICE_TOKEN
            ? { 'X-A4K-Service-Token': process.env.WP_SERVICE_TOKEN }
            : {})
        },
        body: JSON.stringify({ userId })
      }
    );

    if (!response.ok) {
      // 呼叫端會退回預設的免費訂閱
      console.error(`[ERROR] Failed to fetch subscription info for user ${userId}, status: ${response.status}`);
      return null;
    }

    const data = await response.json();
    if (!data.subscription) {
      console.warn(`[WARN] No subscription info returned for user ${userId}, using default free subscription`);
    }
    return data;
  } catch (error) {
    console.error(`[ERROR] 獲取用戶 ${userId} 訂閱信息失敗:`, error);
    return null;
  }
}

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
    
    // 掃描 MonthlyTokenUsage 表格獲取所有用戶的當月使用量
    const scanCommand = new ScanCommand({
      TableName: "MonthlyTokenUsage",
      FilterExpression: "YearMonth = :yearMonth",
      ExpressionAttributeValues: {
        ":yearMonth": yearMonth
      }
    });
    
    const monthlyResponse = await docClient.send(scanCommand);
    const monthlyUsageData = monthlyResponse.Items || [];
    
    // 同時掃描所有歷史使用記錄來獲取所有用戶 ID
    const allUsersCommand = new ScanCommand({
      TableName: "MonthlyTokenUsage",
      ProjectionExpression: "UserId"
    });
    
    const allUsersResponse = await docClient.send(allUsersCommand);
    // 訪客試用與系統計數列不是會員，排除（否則每列都會回呼 WP 查方案）
    const allUserIds = [...new Set((allUsersResponse.Items || []).map(item => item.UserId))]
      .filter(id => !isNonMemberUsageKey(id));
    
    console.log('[DEBUG] 找到的所有用戶 ID:', allUserIds);
    console.log('[DEBUG] 當月有使用記錄的用戶:', monthlyUsageData.map(item => item.UserId));
    
    // 為每個找到的用戶 ID 創建使用記錄（包括本月沒有使用的用戶）
    const enrichedUsageData = await Promise.all(allUserIds.map(async (userId) => {
      // 查找該用戶的當月使用記錄
      const userMonthlyData = monthlyUsageData.find(item => item.UserId === userId);
      
      // 嘗試獲取用戶訂閱信息與基本資料
      const { subscription, profile } = await getUserLookup(userId);
      console.log('[DEBUG] User subscription for aggregated usage data:', {
        userId,
        status: subscription.status,
        type: subscription.type,
        isDefault: !subscription.plan_id || subscription.plan_id === null
      });
      
      // getUserSubscription 現在總是會返回有效的訂閱，所以不需要使用可選鏈運算符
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
        userName: profile.name,
        email: profile.email,
        registeredAt: profile.registered,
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
    }));
    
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
