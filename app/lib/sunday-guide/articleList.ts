import { QueryCommand, type QueryCommandOutput } from '@aws-sdk/lib-dynamodb';
import { createDynamoDBClient } from '@/app/utils/dynamodb';
import { findUnitByAssistantId, getSundayGuideUnitConfig } from '@/app/config/constants';

export const ARTICLE_UNITS = ['agape', 'eastChristHome', 'cfscChurch', 'chinesePastorNetwork', 'jianZhu', 'zhiming-yuan'];

/** 這兩個單位共用一個文件庫，庫裡還有沒列在頁面上的書與文章，「全部」要包含它們。 */
const LIBRARY_BEYOND_LIST = ['chinesePastorNetwork', 'jianZhu'];

export interface Article {
  fileId: string;
  fileName: string;
  sermonTitle: string | null;
  createdAt: string;
}

/** 單位頁面「文档列表」上的文章，由新到舊。 */
export async function listArticles(unitId: string): Promise<Article[]> {
  const doc = await createDynamoDBClient();
  const { assistantId } = getSundayGuideUnitConfig(unitId);
  // 舊記錄沒有 unitId：與 api/sunday-guide/documents 相同，以 assistantId 判斷所屬單位
  const includeUntagged = findUnitByAssistantId(assistantId) === unitId;
  const records: Article[] = [];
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
  return records.filter((r) => !seen.has(r.fileId) && !!seen.add(r.fileId));
}

// 對話每則訊息都要用到列表，短暫快取避免每次讀完整個分區
const cache = new Map<string, { articles: Article[]; expiresAt: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

async function cachedArticles(unitId: string): Promise<Article[]> {
  const hit = cache.get(unitId);
  if (hit && hit.expiresAt > Date.now()) return hit.articles;
  const articles = await listArticles(unitId);
  if (articles.length) cache.set(unitId, { articles, expiresAt: Date.now() + CACHE_TTL_MS });
  return articles;
}

const baseName = (name: string) => name.replace(/\.[a-z0-9]{2,5}$/i, '').trim();

/**
 * 「全部文章」模式的檢索範圍與說明。列表上沒有的（已刪除的舊講章仍留在文件庫）要排除，
 * 並告訴模型有哪些文章、使用者正選著哪一篇；否則它會自己挑一篇當成「這篇」，也數不出總篇數。
 */
export async function allArticlesScope(unitId: string, selectedFileId?: string) {
  const articles = await cachedArticles(unitId);
  const selected = articles.find((a) => a.fileId === selectedFileId);
  const beyondList = LIBRARY_BEYOND_LIST.includes(unitId);
  const titles = new Map<string, string>();
  for (const a of articles) {
    const name = baseName(a.fileName);
    const title = a.sermonTitle && !name.includes(a.sermonTitle) && !a.sermonTitle.includes(name) ? `｜${a.sermonTitle}` : '';
    if (!titles.has(name)) titles.set(name, name + title);
  }
  const sorted = [...titles.values()].sort((a, b) => a.localeCompare(b, 'zh', { numeric: true }));

  const instructions = [
    '【搜索范围：全部文章】',
    '使用者要在全部文章中查找。除非他明确说"这篇""本文"，否则问题不是针对某一篇；即使提到"讲员""牧师"，也可能出自任何一篇。',
    '- 每次回答前先用 file_search 检索；检索词用问题本身的关键词。第一次没找到直接相关的内容，就换关键词再检索一次。',
    '- 只依据检索到的原文回答，并注明出自哪篇文章，例如（出自《文章名》）。内容来自多篇时分别注明。',
    '- 检索到的内容没有直接回答问题时，明确说没有在文章中找到，不要用相近的内容代替，也不要猜。',
    selected
      ? `- 只有使用者说"这篇""本文"时，才是指他目前选中的《${baseName(selected.fileName)}》，这时检索请带上它的标题；其他问题不要把它加进检索词，也不要只在它里面找。`
      : '- 使用者说"这篇"而你无法判断是哪一篇时，请先问清楚是哪一篇，不要自己挑一篇。',
    '- 需要列出多篇文章时，最多列 8 篇，每篇一句话，再问是否要继续列出其他的。',
    '- 搜索全部文章时，每次回答最多 400 字（以此为准，取代前面的字数规定）；即使使用者要求越详细越好，也只讲最重要的两三点，再问想深入哪一部分。',
    beyondList || !sorted.length
      ? '- 你看不到完整的文章目录；被问到总篇数或完整清单时，请说明无法列出全部。'
      : `- 被问到篇数或篇名时，以下面的目录为准，共 ${sorted.length} 篇。目录只有标题，文章内容仍要检索。\n\n文章目录：\n${sorted.join('\n')}`,
  ].join('\n');

  return {
    instructions,
    filters: beyondList || !articles.length
      ? undefined
      : { key: 'sgFileId', type: 'in' as const, value: articles.map((a) => a.fileId) },
  };
}
