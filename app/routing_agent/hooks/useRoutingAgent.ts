import { useState, useCallback, useRef } from 'react';
import { readNdjson } from '@/app/lib/ndjson';

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

interface UseRoutingAgentOptions {
  userId: string;
}

export function useRoutingAgent({ userId }: UseRoutingAgentOptions) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* 送出時要讀到最新的對話；setState 的 updater 不保證立刻執行，不能拿來讀值 */
  const messagesRef = useRef<Message[]>(messages);
  messagesRef.current = messages;

  const sendMessage = useCallback(async (content: string) => {
    if (!content.trim()) {
      setError('訊息不能為空');
      return;
    }

    if (isLoading) return;

    try {
      setIsLoading(true);
      setError(null);

      // 新建用戶訊息
      const userMessage: Message = {
        id: `msg_${Date.now()}_user`,
        role: 'user',
        content: content.trim(),
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, userMessage]);

      // 組合對話歷史（不含剛加入的用戶訊息，以免重複）
      const history = messagesRef.current.map((m) => ({
        role: m.role,
        content: m.content,
      }));

      // 發送到路由助手專屬端點
      const response = await fetch('/api/routing-agent/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: content.trim(),
          userId,
          history,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          errorData?.error || 
          errorData?.details?.message ||
          `API 錯誤: ${response.status}`
        );
      }

      // 處理流式回應
      if (!response.body) {
        throw new Error('無法讀取回應流');
      }

      let assistantContent = '';
      const assistantId = `msg_${Date.now()}_assistant`;
      const timestamp = new Date();

      await readNdjson(response.body, (data) => {
        if (!data?.content) return;
        assistantContent += data.content;
        const reply: Message = { id: assistantId, role: 'assistant', content: assistantContent, timestamp };
        setMessages((prev) =>
          prev.some((m) => m.id === assistantId)
            ? prev.map((m) => (m.id === assistantId ? reply : m))
            : [...prev, reply]
        );
      });

      if (!assistantContent) {
        setError('未收到有效的回應');
      }
    } catch (err) {
      const errorMsg =
        err instanceof Error ? err.message : '發送訊息失敗，請稍後重試';
      setError(errorMsg);
      console.error('[useRoutingAgent] Error:', err);
    } finally {
      setIsLoading(false);
    }
  }, [userId, isLoading]);

  const resetConversation = useCallback(() => {
    setMessages([]);
    setError(null);
  }, []);

  return {
    messages,
    isLoading,
    error,
    sendMessage,
    resetConversation,
  };
}
