import { DynamoDBDocumentClient, GetCommand, QueryCommand, type QueryCommandOutput } from "@aws-sdk/lib-dynamodb";
import { NextResponse } from 'next/server';
import { getConcernLabel } from '../../types/homeschool';
import { getRequestIdentity, unauthorized } from '../../lib/identity/server';
import { checkCredits, recordUsage } from '../../lib/credits';
import { createDynamoDBClient } from '../../utils/dynamodb';
import { getOpenAI } from '../../lib/openai/client';
import { resolveAssistantProfile, AssistantNotFoundError } from '../../lib/openai/profiles';
import { ConversationAccessError, ensureConversation } from '../../lib/openai/conversation';
import { toTokenUsage, extractResponseText } from '../../lib/openai/responses';
import { acquireConversationLock, releaseConversationLock } from '../../lib/openai/conversationLock';
import { getSundayGuideUnitConfig, findUnitByAssistantId, VECTOR_STORE_IDS } from '../../config/constants';
import { allArticlesScope, ARTICLE_UNITS } from '../../lib/sunday-guide/articleList';
import { ALL_ARTICLES_MAX_OUTPUT_TOKENS, CHAT_REPLY_STYLES, DEFAULT_CHAT_MAX_OUTPUT_TOKENS } from '../../config/chatReplyStyles';

// Ensure dynamic behavior on Amplify/Next.js App Router
export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const runtime = 'nodejs';

// 获取 DynamoDB 客户端函数
const getDocClient = async (): Promise<DynamoDBDocumentClient> => {
  return await createDynamoDBClient();
};

// 訪客單則訊息長度上限（避免貼整篇長文燒掉試用額度與成本）
const GUEST_MAX_MESSAGE_CHARS = 2000;

// CORS 配置
const ALLOWED_ORIGINS = [
  'https://main.d1b5nk0vz3t0hz.amplifyapp.com',
  process.env.NEXT_PUBLIC_PRIMARY_DOMAIN || 'https://ai4kingdom.org',
  process.env.NEXT_PUBLIC_FALLBACK_DOMAIN || 'https://ai4kingdom.com',
  'http://localhost:3000'
];

function setCORSHeaders(origin: string | null) {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-WP-Nonce, X-Requested-With, Accept, X-A4K-Auth, X-A4K-Guest',
  });

  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    // 添加 Vary 头以支持多源
    headers.set('Vary', 'Origin');
  }

  return headers;
}

// 構建 Homeschool 孩子資料段落（接在助手原本人設之後），強制助手在回覆中引用孩子資料
async function buildHomeschoolChildContext(userId?: string) {
  if (!userId) return undefined;
  try {
    const doc = await getDocClient();
    const get = new GetCommand({
      TableName: 'HomeschoolPrompts',
      Key: { UserId: String(userId) }
    });
    const res = await doc.send(get);
    const data: any = res.Item || {};
    if (!data || (!data.childName && !data.age && !data.gender && !data.concerns)) return undefined;

    const parts: string[] = [];
    if (data.childName) parts.push(`姓名：${data.childName}`);
    if (typeof data.age === 'number') parts.push(`年齡：${data.age} 歲`);
    if (data.gender) parts.push(`性別：${data.gender === 'male' ? '男孩' : '女孩'}`);
    if (Array.isArray(data.concerns) && data.concerns.length > 0) {
      const labels = data.concerns.map((c: string) => getConcernLabel(c));
      const other = data.concerns.includes('other') && data.otherConcern ? `（${data.otherConcern}）` : '';
      parts.push(`主要關注：${labels.join('、')}${other}`);
    }
    if (data.basicInfo) parts.push(`基本情況：${data.basicInfo}`);
    if (data.recentChanges) parts.push(`近期變化：${data.recentChanges}`);

    // 「學生資料：…」那一行由前端顯示，這裡不再要求助手輸出，避免重複
    return `【孩子資料】\n以下是家長填寫的孩子資料，請務必根據此資料提供個人化建議。若資料不完整，可友善提醒家長點聊天視窗右上角的「📝 孩子資料」補充。\n${parts.map(p => `- ${p}`).join('\n')}`;
  } catch (e) {
    console.warn('[WARN] 構建 Homeschool 指令失敗，將略過:', e);
    return undefined;
  }
}

// 撞到輸出上限時，已寫好的內容照常顯示，並提示可以接著問
const CONTINUE_HINT = '\n\n（回答较长，先到这里。输入「继续」可以接着看。）';

function hitOutputLimit(response: any): boolean {
  return response?.status === 'incomplete' && response?.incomplete_details?.reason === 'max_output_tokens';
}

// 將 Responses API 串流事件轉譯為前端既有的 Assistants 事件格式（維持 SSE 合約不變）
function sseEncode(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

export async function POST(request: Request) {
  const openai = getOpenAI();
  let lockedConversationId: string | null = null;
  try {
    console.log('[DEBUG] 接收到聊天請求:', {
      method: request.method,
      url: request.url,
      contentType: request.headers.get('content-type'),
      timestamp: new Date().toISOString()
    });

    // 驗證請求體
    let requestBody;
    try {
      requestBody = await request.json();
      console.log('[DEBUG] 解析請求體成功:', {
        hasMessage: !!requestBody.message,
        hasConfig: !!requestBody.config,
        hasUserId: !!requestBody.userId,
        configType: requestBody.config?.type
      });
    } catch (parseError) {
      console.error('[ERROR] 解析請求體失敗:', parseError);
      const origin = request.headers.get('origin');
      const headers = setCORSHeaders(origin);
      return NextResponse.json({
        error: '請求格式無效',
        details: '無法解析請求體'
      }, {
        status: 400,
        headers
      });
    }

    const { message, threadId, config, unitId, fileId, searchScope } = requestBody;

    // 身分一律由簽章 token 判定，不再相信 body 裡的 userId
    const identity = getRequestIdentity(request);
    if (!identity) {
      const headers = setCORSHeaders(request.headers.get('origin'));
      const res = unauthorized();
      headers.forEach((v, k) => res.headers.set(k, v));
      return res;
    }
    const userId = identity.id;

    if (identity.kind === 'guest' && typeof message === 'string' && message.length > GUEST_MAX_MESSAGE_CHARS) {
      return NextResponse.json({
        error: `訪客單則訊息上限為 ${GUEST_MAX_MESSAGE_CHARS} 字，登入後可輸入更長內容。`
      }, { status: 400, headers: setCORSHeaders(request.headers.get('origin')) });
    }

    const creditError = await checkCredits(identity, request);
    if (creditError) {
      setCORSHeaders(request.headers.get('origin')).forEach((v, k) => creditError.headers.set(k, v));
      return creditError;
    }

    // 驗證必要參數
    if (!message || !config || !config.assistantId) {
      console.error('[ERROR] 缺少必要參數:', {
        hasMessage: !!message,
        hasConfig: !!config,
        hasAssistantId: !!config?.assistantId
      });
      const origin = request.headers.get('origin');
      const headers = setCORSHeaders(origin);
      return NextResponse.json({
        error: '缺少必要參數',
        details: '需要 message, config 和 assistantId'
      }, {
        status: 400,
        headers
      });
    }

    // 單位識別（目前僅支援 agape 額外隔離）
    const isAgapeUnit = unitId === 'agape' || (config?.type === 'sunday-guide' && typeof request.headers.get('referer') === 'string' && request.headers.get('referer')?.includes('agape-church'));

    // 如為 agape 強制覆寫 vectorStoreId 為專用向量庫（若存在）
    if (isAgapeUnit) {
      try {
        if (VECTOR_STORE_IDS.AGAPE_CHURCH) {
          config.vectorStoreId = VECTOR_STORE_IDS.AGAPE_CHURCH;
        }
      } catch (e) {
        console.warn('[WARN] 無法載入 VECTOR_STORE_IDS 以覆寫 Agape 向量庫', e);
      }
    }

    // 只能檢索本站自己的共用文件庫；其他 ID（例如單次上傳時建立的庫）一律拒絕
    if (config.vectorStoreId && !Object.values(VECTOR_STORE_IDS).includes(config.vectorStoreId)) {
      return NextResponse.json({ error: '文件庫無效' }, {
        status: 400,
        headers: setCORSHeaders(request.headers.get('origin'))
      });
    }

    // 解析 assistant 對應的 model/instructions（沿用舊行為：無效 assistantId 直接回 400）
    let profile;
    try {
      profile = await resolveAssistantProfile(openai, config.assistantId);
    } catch (error) {
      if (error instanceof AssistantNotFoundError) {
        console.error('[ERROR] 助手验证失败:', { assistantId: config.assistantId, error });
        const origin = request.headers.get('origin');
        const headers = setCORSHeaders(origin);
        return NextResponse.json({
          error: '助手ID无效',
          details: {
            message: error.message,
            assistantId: config.assistantId,
          }
        }, { status: 400, headers });
      }
      throw error;
    }

    // 取得或建立 conversation；舊 thread_ ID 會被懶遷移為 conversation
    // 只能接續自己的對話，不是本人的會丟 ConversationAccessError
    const { conversationId, migrated } = await ensureConversation(openai, threadId, {
      userId,
      type: config.type,
      assistantId: config.assistantId,
      vectorStoreId: config.vectorStoreId
    });
    if (migrated) {
      console.log('[INFO] 舊 thread 已遷移:', { threadId, conversationId });
    }

    // 併發保護：同一對話僅允許一個進行中的請求（DynamoDB 條件寫入，跨 instance 安全）
    if (!(await acquireConversationLock(conversationId))) {
      const originBusy = request.headers.get('origin');
      const headersBusy = setCORSHeaders(originBusy);
      return NextResponse.json({
        error: 'ThreadBusy',
        message: '上一輪回覆尚未完成，請稍候再發送。',
        threadId: conversationId
      }, { status: 409, headers: headersBusy });
    }
    lockedConversationId = conversationId;

    // Homeschool：孩子資料接在助手人設之後一起送，不取代人設
    const homeschoolChildContext = config.type === 'homeschool' && identity.kind === 'member'
      ? await buildHomeschoolChildContext(identity.userId)
      : undefined;
    const replyStyle = Object.hasOwn(CHAT_REPLY_STYLES, config.assistantId)
      ? CHAT_REPLY_STYLES[config.assistantId]
      : undefined;

    // 使用者選了「全部文章」：搜尋該單位列表上的所有文章。unitId 來自前端，文件庫相符才採用。
    // 手機 App 不送 searchScope，沒帶 fileId 就是搜尋全部
    const wantsAll = searchScope === 'all' || (searchScope === undefined && !fileId);
    let allScope: Awaited<ReturnType<typeof allArticlesScope>> | undefined;
    if (wantsAll && ARTICLE_UNITS.includes(unitId) && getSundayGuideUnitConfig(unitId).vectorStoreId === config.vectorStoreId) {
      try {
        allScope = await allArticlesScope(unitId, typeof fileId === 'string' ? fileId : undefined);
      } catch (e) {
        console.warn('[WARN] 無法讀取文章列表，改為搜尋整庫:', e);
      }
    }
    const instructions = [profile.instructions, homeschoolChildContext, replyStyle?.instructions, allScope?.instructions].filter(Boolean).join('\n\n') || undefined;

    // 若前端帶了選定的講章 fileId，且該記錄確實屬於本對話的單位/助手，就把 file_search 限縮到這篇；
    // 否則（沒選、或 fileId 是別頁殘留）維持搜尋整個單位向量庫。
    // 檢查對象包含：本對話的 assistantId + 該單位的專屬 assistantId（jian-zhu 用 SUNDAY_GUIDE 助手
    // 對話但記錄掛在 JIAN_ZHU；zhiming-yuan 舊記錄掛在 SUNDAY_GUIDE）。
    let scopedFileId: string | null = null;
    if (searchScope !== 'all' && fileId && typeof fileId === 'string') {
      const candidateAssistantIds = new Set<string>();
      if (config.assistantId) candidateAssistantIds.add(config.assistantId);
      if (unitId) {
        const uc = getSundayGuideUnitConfig(unitId);
        if (uc?.assistantId) candidateAssistantIds.add(uc.assistantId);
      }
      try {
        const doc = await getDocClient();
        const table = process.env.NEXT_PUBLIC_SUNDAY_GUIDE_TABLE || 'SundayGuide';
        for (const aid of candidateAssistantIds) {
          // DynamoDB 每頁最多讀 1MB，而且是「套 FilterExpression 前」計算；分區有好幾頁，
          // 必須翻到找到為止，只看第一頁會漏掉大部分講章而誤搜整庫。同理不能用 Limit。
          let rec: Record<string, any> | undefined;
          let lastKey: Record<string, any> | undefined;
          do {
            const q: QueryCommandOutput = await doc.send(new QueryCommand({
              TableName: table,
              KeyConditionExpression: 'assistantId = :aid',
              FilterExpression: 'fileId = :fid',
              ProjectionExpression: 'assistantId, unitId',
              ExpressionAttributeValues: { ':aid': aid, ':fid': fileId },
              ExclusiveStartKey: lastKey,
            }));
            rec = q.Items?.[0];
            lastKey = q.LastEvaluatedKey;
          } while (!rec && lastKey);
          if (!rec) continue;
          // 只有當「該講章生成內容所在的單位向量庫」== 本對話實際檢索的向量庫時才限縮，
          // 否則過濾會套用在沒有這些檔案的庫上，導致檢索不到（例如 jian-zhu 對話目前指向
          // 通用 SUNDAY_GUIDE 向量庫，但其生成內容在 JIAN_ZHU 向量庫）。
          const recUnit = rec.unitId || findUnitByAssistantId(rec.assistantId);
          const recStore = getSundayGuideUnitConfig(recUnit)?.vectorStoreId;
          if (recStore && recStore === config.vectorStoreId) {
            scopedFileId = fileId;
            console.log('[DEBUG] Chat 檢索限縮至選定講章:', { fileId, matchedAssistantId: aid, recUnit });
          } else {
            console.log('[DEBUG] 選定講章所屬向量庫與本對話不符，不限縮:', { fileId, recUnit, recStore, chatStore: config.vectorStoreId });
          }
          break;
        }
        if (!scopedFileId) {
          console.log('[DEBUG] 未限縮檢索（未找到記錄或向量庫不符），搜尋整庫:', { fileId, tried: [...candidateAssistantIds], unitId });
        }
      } catch (e) {
        console.warn('[WARN] 驗證選定 fileId 失敗，改為搜尋整庫:', e);
      }
    }

    const fileSearchTool = config.vectorStoreId
      ? {
          type: 'file_search' as const,
          vector_store_ids: [config.vectorStoreId],
          // 限制檢索片段數以壓低 input token（預設約 20 段會把整段內容塞進上下文）
          max_num_results: 8,
          ...(scopedFileId ? { filters: { key: 'sgFileId', type: 'eq' as const, value: scopedFileId } } : {}),
          ...(allScope?.filters ? { filters: allScope.filters } : {}),
        }
      : null;

    const baseParams = {
      model: profile.model,
      ...(instructions ? { instructions } : {}),
      conversation: conversationId,
      input: [{ role: 'user' as const, content: String(message) }],
      max_output_tokens: replyStyle?.maxOutputTokens ?? (allScope ? ALL_ARTICLES_MAX_OUTPUT_TOKENS : DEFAULT_CHAT_MAX_OUTPUT_TOKENS),
      // 對話問答不需要深度推理；gpt-5.6 預設 medium 會產生大量計費的推理 token，改用 low
      reasoning: { effort: 'low' as const },
      ...(fileSearchTool ? { tools: [fileSearchTool] } : {})
    };

    // 检查是否請求流式輸出
    if (config.stream) {
      console.log('[DEBUG] 處理流式請求:', {
        userId,
        assistantId: config.assistantId,
        model: profile.model,
        conversationId,
        vectorStoreId: config.vectorStoreId || 'none'
      });

      const responseStream = await openai.responses.create({ ...baseParams, stream: true });

      // 將 Responses 事件轉譯為前端沿用的 Assistants 事件形狀後下發
      const stream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          let responseId: string | null = null;
          let hasText = false;
          const sendText = (value: string) => controller.enqueue(encoder.encode(sseEncode({
            event: 'thread.message.delta',
            data: { delta: { content: [{ type: 'text', text: { value } }] } }
          })));
          const finish = async (response: any) => {
            // 記錄 token 使用量（Responses usage → 內部 Run usage 形狀）
            const tokenUsage = toTokenUsage(response?.usage);
            if (tokenUsage) {
              await recordUsage(identity, tokenUsage, request);
              controller.enqueue(encoder.encode(sseEncode({ event: 'usage.recorded', usage: tokenUsage })));
            }
            controller.enqueue(encoder.encode(sseEncode({
              event: 'thread.run.completed',
              data: { id: responseId || response?.id, thread_id: conversationId }
            })));
            controller.enqueue(encoder.encode(sseEncode({ event: 'done' })));
          };

          try {
            for await (const event of responseStream as AsyncIterable<any>) {
              switch (event.type) {
                case 'response.created': {
                  responseId = event.response?.id || null;
                  controller.enqueue(encoder.encode(sseEncode({
                    event: 'thread.run.created',
                    data: { id: responseId, thread_id: conversationId }
                  })));
                  break;
                }
                case 'response.output_text.delta': {
                  if (event.delta?.trim()) hasText = true;
                  sendText(event.delta);
                  break;
                }
                case 'response.completed': {
                  await finish(event.response);
                  break;
                }
                case 'response.failed':
                case 'response.incomplete': {
                  if (hasText && hitOutputLimit(event.response)) {
                    sendText(CONTINUE_HINT);
                    await finish(event.response);
                    break;
                  }
                  console.error('[ERROR] Responses 串流未正常完成:', event.type, event.response?.error || event.response?.incomplete_details);
                  controller.enqueue(encoder.encode(sseEncode({
                    event: 'thread.run.failed',
                    data: {
                      id: responseId,
                      thread_id: conversationId,
                      last_error: event.response?.error || event.response?.incomplete_details || null
                    }
                  })));
                  controller.enqueue(encoder.encode(sseEncode({ event: 'done' })));
                  break;
                }
                case 'error': {
                  console.error('[ERROR] Responses 串流錯誤事件:', event);
                  controller.enqueue(encoder.encode(sseEncode({
                    event: 'thread.run.failed',
                    data: { id: responseId, thread_id: conversationId, last_error: { message: event.message || '串流錯誤' } }
                  })));
                  controller.enqueue(encoder.encode(sseEncode({ event: 'done' })));
                  break;
                }
                default:
                  // 其他事件（file_search 進度等）前端不需要，略過
                  break;
              }
            }
          } catch (error) {
            console.error('[ERROR] 流式處理錯誤:', error);
            controller.enqueue(encoder.encode(sseEncode({
              event: 'error',
              error: error instanceof Error ? error.message : '流式處理失敗'
            })));
          } finally {
            try {
              controller.close();
            } catch (e) {
              console.warn('[WARN] 流關閉時發生錯誤:', e);
            }
            // 無論成功或錯誤釋放鎖
            await releaseConversationLock(conversationId);
          }
        },
        async cancel() {
          console.log('[DEBUG] 客戶端斷開連接，串流已取消');
          await releaseConversationLock(conversationId);
        }
      });

      // 設置 CORS 標頭
      const origin = request.headers.get('origin');
      const corsHeaders = setCORSHeaders(origin);

      // 返回流式响应
      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          ...Object.fromEntries(corsHeaders.entries())
        }
      });
    }

    // 非流式请求：單次呼叫即完成（不再需要輪詢）
    const response = await openai.responses.create(baseParams);

    const partialReply = hitOutputLimit(response) ? extractResponseText(response).trim() : '';
    if ((response as any).status && (response as any).status !== 'completed' && !partialReply) {
      console.error('[ERROR] 助手回應未完成:', (response as any).status, (response as any).error);
      throw new Error(`Assistant response failed with status: ${(response as any).status}`);
    }

    const assistantReply = partialReply ? partialReply + CONTINUE_HINT : extractResponseText(response);

    // 添加 token 使用量记录
    const tokenUsage = toTokenUsage((response as any).usage);
    if (!tokenUsage) {
      console.warn('[WARN] 非流式模式完成但缺少 usage 資料，無法記錄 token 使用量');
    } else {
      await recordUsage(identity, tokenUsage, request);
    }

    await releaseConversationLock(conversationId);
    lockedConversationId = null;

    // 設置 CORS 標頭
    const origin = request.headers.get('origin');
    const headers = setCORSHeaders(origin);

    return NextResponse.json({
      success: true,
      reply: assistantReply,
      threadId: conversationId,
      debug: {
        responseId: response.id,
        status: (response as any).status || 'completed'
      }
    }, { headers });

  } catch (error) {
    // 發生錯誤時釋放鎖
    if (lockedConversationId) {
      await releaseConversationLock(lockedConversationId);
    }
    if (error instanceof ConversationAccessError) {
      return NextResponse.json({ error: '找不到這段對話，請開始新的對話' }, {
        status: 404,
        headers: setCORSHeaders(request.headers.get('origin'))
      });
    }
    console.error('[ERROR] 聊天API错误:', {
      error,
      type: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined
    });

    // 獲取 origin 並設置 CORS 標頭
    const origin = request.headers.get('origin');
    const headers = setCORSHeaders(origin);

    return NextResponse.json({
      error: '聊天請求失敗，請稍後再試'
    }, {
      status: 500,
      headers
    });
  }
}

// 保留 OPTIONS 方法用于 CORS
export async function OPTIONS(request: Request) {
  const origin = request.headers.get('origin');
  const headers = setCORSHeaders(origin);

  return new Response(null, {
    status: 204,
    headers
  });
}
