import { ASSISTANT_IDS } from './constants';

export interface ChatReplyStyle {
  /** 接在助手人設之後，只用於聊天；講章生成共用同一份人設，不受影響 */
  instructions: string;
  maxOutputTokens: number;
}

export const DEFAULT_CHAT_MAX_OUTPUT_TOKENS = 2500;

/** 搜尋全部文章時，沒有簡短回答設定的助手也要限制長度（實測祝健一題寫到 33 秒，會逾時） */
export const ALL_ARTICLES_MAX_OUTPUT_TOKENS = 1000;

// Amplify Hosting 不支援串流，整篇寫完才送出，超過約 30 秒就回空白 500。
// 下列助手的人設是「講章整理」範本，不加限制時一題要 22–55 秒。
const shortReply = (source: string): ChatReplyStyle => ({
  maxOutputTokens: 1000,
  instructions: `【聊天回答方式】
你现在是在聊天窗口里回答提问，不是在整理讲章。除非使用者明确要求整理讲章，否则不要套用上面的标题、总结、灵修或查经格式。
- 除了问候或道谢，每次回答前都要先用 file_search 检索文件，并以检索到的内容为依据。
- 直接回答问题，用两到三个短段落，总长约 300 字以内。
- 引用最相关的一两处经文或${source}内容即可。
- 即使使用者要求详细说明，也请控制在 600 字以内，先讲重点，再问对方想深入哪一部分。
- 使用与提问相同的语言（简体或繁体）。`,
});

export const CHAT_REPLY_STYLES: Record<string, ChatReplyStyle> = {
  [ASSISTANT_IDS.ZHIMING_YUAN]: shortReply('《耶稣颂》'),
  [ASSISTANT_IDS.SUNDAY_GUIDE]: shortReply('讲章'),
  [ASSISTANT_IDS.AGAPE_CHURCH]: shortReply('讲章'),
  [ASSISTANT_IDS.EAST_CHRIST_HOME]: shortReply('讲章'),
  [ASSISTANT_IDS.CFSC_CHURCH]: shortReply('讲章'),
};
