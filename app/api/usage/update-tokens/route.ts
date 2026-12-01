import { NextResponse } from 'next/server';
import { updateMonthlyTokenUsage } from '@/app/utils/monthlyTokenUsage';
import { requireMember } from '@/app/lib/identity/server';
import { apiClientOf, recordClientAiUsage } from '@/app/lib/analytics/store';

/**
 * POST /api/usage/update-tokens
 * 伺服器端更新用戶 Token 使用量（替代直接從 client 呼叫 DynamoDB）
 *
 * Body: {
 *   userId: string,
 *   type: 'upload' | 'process' | 'transcribe',
 *   estimatedPages?: number
 * }
 */

// 各操作的 Token 消耗估算常數（與 fileProcessingTokens.ts 保持一致）
const FILE_PROCESSING_TOKENS = {
  UPLOAD: {
    prompt_tokens: 100,
    completion_tokens: 50,
    total_tokens: 150,
    retrieval_tokens: 0,
  },
  PROCESS: {
    prompt_tokens: 1500,
    completion_tokens: 800,
    total_tokens: 2300,
    retrieval_tokens: 1000,
  },
  PER_PAGE: {
    prompt_tokens: 250,
    completion_tokens: 120,
    total_tokens: 370,
    retrieval_tokens: 200,
  },
  // Whisper 音頻轉錄（AI 語音識別 + GPT 格式化）
  TRANSCRIBE: {
    prompt_tokens: 1000,
    completion_tokens: 500,
    total_tokens: 1500,
    retrieval_tokens: 500,
  },
  PER_PAGE_TRANSCRIBE: {
    prompt_tokens: 200,
    completion_tokens: 100,
    total_tokens: 300,
    retrieval_tokens: 100,
  },
};

export async function POST(request: Request) {
  // 上傳／轉錄流程的扣點；只記在本人帳上（不採信 body 的 userId）
  const auth = requireMember(request);
  if ('response' in auth) return auth.response;
  const userId = auth.identity.userId;

  try {
    const body = await request.json();
    const { type, estimatedPages = 1 } = body;

    if (type !== 'upload' && type !== 'process' && type !== 'transcribe') {
      return NextResponse.json(
        { error: 'type must be "upload", "process", or "transcribe"' },
        { status: 400 }
      );
    }

    let usage;

    if (type === 'upload') {
      const pages = Math.max(1, Number(estimatedPages) || 1);
      usage = {
        prompt_tokens: FILE_PROCESSING_TOKENS.UPLOAD.prompt_tokens * pages,
        completion_tokens: FILE_PROCESSING_TOKENS.UPLOAD.completion_tokens * pages,
        total_tokens: FILE_PROCESSING_TOKENS.UPLOAD.total_tokens * pages,
        retrieval_tokens: 0,
      };
    } else if (type === 'transcribe') {
      // Whisper 轉錄：estimatedPages 由 charCount / 2000 估算
      const pages = Math.max(1, Number(estimatedPages) || 3);
      usage = {
        prompt_tokens:
          FILE_PROCESSING_TOKENS.TRANSCRIBE.prompt_tokens +
          FILE_PROCESSING_TOKENS.PER_PAGE_TRANSCRIBE.prompt_tokens * pages,
        completion_tokens:
          FILE_PROCESSING_TOKENS.TRANSCRIBE.completion_tokens +
          FILE_PROCESSING_TOKENS.PER_PAGE_TRANSCRIBE.completion_tokens * pages,
        total_tokens:
          FILE_PROCESSING_TOKENS.TRANSCRIBE.total_tokens +
          FILE_PROCESSING_TOKENS.PER_PAGE_TRANSCRIBE.total_tokens * pages,
        retrieval_tokens:
          FILE_PROCESSING_TOKENS.TRANSCRIBE.retrieval_tokens +
          FILE_PROCESSING_TOKENS.PER_PAGE_TRANSCRIBE.retrieval_tokens * pages,
      };
    } else {
      // process
      const pages = Math.max(1, Number(estimatedPages) || 5);
      usage = {
        prompt_tokens:
          FILE_PROCESSING_TOKENS.PROCESS.prompt_tokens +
          FILE_PROCESSING_TOKENS.PER_PAGE.prompt_tokens * pages,
        completion_tokens:
          FILE_PROCESSING_TOKENS.PROCESS.completion_tokens +
          FILE_PROCESSING_TOKENS.PER_PAGE.completion_tokens * pages,
        total_tokens:
          FILE_PROCESSING_TOKENS.PROCESS.total_tokens +
          FILE_PROCESSING_TOKENS.PER_PAGE.total_tokens * pages,
        retrieval_tokens:
          FILE_PROCESSING_TOKENS.PROCESS.retrieval_tokens +
          FILE_PROCESSING_TOKENS.PER_PAGE.retrieval_tokens * pages,
      };
    }

    console.log('[update-tokens] Deducting tokens:', { userId, type, estimatedPages, usage });

    await updateMonthlyTokenUsage(userId, usage);
    const client = apiClientOf(request);
    if (client) await recordClientAiUsage(client, 'member', String(userId), usage.total_tokens);

    return NextResponse.json({ success: true, deducted: usage });
  } catch (error: any) {
    console.error('[update-tokens] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to update token usage' },
      { status: 500 }
    );
  }
}
