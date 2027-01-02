import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
import { getRequestIdentity, unauthorized } from '@/app/lib/identity/server';
import { checkCredits, recordUsage, type TokenUsage } from '@/app/lib/credits';
import { INTENT_ROUTER_PROMPT, classifierInput, parseCategory, systemPromptFor, type HistoryItem } from '@/app/lib/routingAgent';

const GUEST_MAX_MESSAGE_CHARS = 2000;

function toUsage(u?: OpenAI.CompletionUsage | null): TokenUsage | null {
  if (!u) return null;
  return {
    prompt_tokens: u.prompt_tokens || 0,
    completion_tokens: u.completion_tokens || 0,
    total_tokens: u.total_tokens || 0,
    retrieval_tokens: 0,
  };
}

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const runtime = 'nodejs';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// ── API ROUTE ─────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { message, history = [] } = body;

    if (!message || typeof message !== 'string' || !message.trim()) {
      return NextResponse.json({ error: '訊息不能為空' }, { status: 400 });
    }
    const identity = getRequestIdentity(req);
    if (!identity) return unauthorized();
    if (identity.kind === 'guest' && message.length > GUEST_MAX_MESSAGE_CHARS) {
      return NextResponse.json({ error: `訪客單則訊息上限為 ${GUEST_MAX_MESSAGE_CHARS} 字` }, { status: 400 });
    }
    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json({ error: 'Missing OPENAI_API_KEY' }, { status: 500 });
    }
    const creditError = await checkCredits(identity, req);
    if (creditError) return creditError;

    // ── Step 1: 組合對話歷史 ──────────────────────────────────────────────────
    // 歷史由前端送來、可被任意塞長；只取最近 10 則並截斷，避免單次請求成本失控
    const historyMessages: HistoryItem[] = (Array.isArray(history) ? history : [])
      .filter((m: { role: string; content: string }) =>
        (m.role === 'user' || m.role === 'assistant') && m.content,
      )
      .slice(-10)
      .map((m: { role: string; content: string }) => ({
        role: m.role as 'user' | 'assistant',
        content: String(m.content).slice(0, 4000),
      }));

    // ── Step 2: 意圖分類（非串流）────────────────────────────────────────────
    const classifyRes = await openai.chat.completions.create({
      model: 'gpt-5.6-terra',
      // gpt-5.6-terra 為推理模型：不支援 temperature。意圖分類僅需輕量推理。
      reasoning_effort: 'low',
      max_completion_tokens: 2000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: INTENT_ROUTER_PROMPT },
        { role: 'user', content: classifierInput(message.trim(), historyMessages) },
      ],
    });

    const category = parseCategory(classifyRes.choices[0]?.message.content);
    console.log('[routing-agent] category:', category);
    const classifyUsage = toUsage(classifyRes.usage);
    if (classifyUsage) await recordUsage(identity, classifyUsage, req);

    // ── Step 3: 選擇 system prompt 並串流回應 ────────────────────────────────
    const stream = await openai.chat.completions.create({
      model: 'gpt-5.6-terra',
      stream: true,
      // 最後一個 chunk 會附上 usage，用來記帳
      stream_options: { include_usage: true },
      // gpt-5.6-terra 為推理模型：max_tokens 改用 max_completion_tokens（含推理 token），不支援 temperature。
      // 串流對話用 low effort，兼顧回答品質與首字延遲。
      reasoning_effort: 'low',
      // 正文上限約 400 字；Amplify 30 秒會切斷回應，這裡再加一道保險
      max_completion_tokens: 1500,
      messages: [
        { role: 'system', content: systemPromptFor(category) },
        ...historyMessages,
        { role: 'user', content: message.trim() },
      ],
    });

    const encoder = new TextEncoder();
    const readableStream = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            const content = chunk.choices[0]?.delta?.content;
            if (content) {
              controller.enqueue(encoder.encode(JSON.stringify({ content }) + '\n'));
            }
            const streamUsage = toUsage(chunk.usage);
            if (streamUsage) await recordUsage(identity, streamUsage, req);
          }
        } catch (err) {
          controller.error(err);
        } finally {
          controller.close();
        }
      },
    });

    return new Response(readableStream, {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Transfer-Encoding': 'chunked',
        'Cache-Control': 'no-cache, no-store',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (error: any) {
    console.error('[routing-agent/chat] Error:', error?.message ?? error);
    return NextResponse.json(
      { error: error?.message ?? '伺服器發生錯誤，請稍後再試' },
      { status: 500 },
    );
  }
}
