'use client';

import { useEffect, useRef, useState } from 'react';
import WithChat from '../layouts/WithChat';
import { useAuth } from '../../contexts/AuthContext';
import { useChat } from '../../contexts/ChatContext';
import type { ChatType } from '../../config/chatTypes';
import ConversationList from '../ConversationList';
import MessageList from './MessageList';
import ScopedChatInput from './ScopedChatInput';
import AIFloatingBubble from './AIFloatingBubble';
import styles from './SermonChat.module.css';

interface SermonChatProps {
  chatType: ChatType;
  title: string;
  unitId: string;
  allNoun?: string;
  /** 新對話最上方的問候語：只顯示在畫面上，不寫進對話紀錄 */
  intro?: string;
}

/**
 * 教會／牧者頁的浮動聊天。自己等登入確認，所以頁面內容不必包在 WithChat 裡等待。
 */
export default function SermonChat(props: SermonChatProps) {
  return (
    <WithChat chatType={props.chatType}>
      <SermonChatPanel {...props} />
    </WithChat>
  );
}

function SermonChatPanel({ chatType, title, unitId, allNoun, intro }: SermonChatProps) {
  const { user, identityId } = useAuth();
  // 訪客也能使用聊天：對話紀錄以身分 id（會員 userId／訪客 guest id）為 key
  const chatUserId = user?.user_id || identityId;
  const [chatOpen, setChatOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showIntro, setShowIntro] = useState(true);
  const {
    messages, currentThreadId, setCurrentThreadId, sendMessage,
    isLoading, error, setError, setMessages, loadChatHistory,
  } = useChat();
  const shouldLoadHistory = useRef(false);

  useEffect(() => {
    if (error) {
      const t = setTimeout(() => setError(''), 8000);
      return () => clearTimeout(t);
    }
  }, [error, setError]);

  useEffect(() => {
    if (currentThreadId && chatUserId && shouldLoadHistory.current) {
      shouldLoadHistory.current = false;
      loadChatHistory(chatUserId);
    }
  }, [currentThreadId]);

  const handleCreateNewThread = () => {
    setCurrentThreadId(null);
    setMessages([]);
    setShowIntro(true);
  };

  const handleSelectThread = (threadId: string) => {
    if (threadId === currentThreadId) return;
    shouldLoadHistory.current = true;
    setError('');
    setMessages([]);
    setShowIntro(false);
    setCurrentThreadId(threadId);
    setSidebarOpen(false);
  };

  const handleSendMessage = async (message: string) => {
    await sendMessage(message);
    window.dispatchEvent(new CustomEvent('refreshConversations'));
  };

  if (!chatUserId) return null;

  return (
    <>
      <div className={`${styles.floatingPanel}${chatOpen ? ' ' + styles.panelOpen : ''}`}>
        <div className={styles.panelHeader}>
          <span className={styles.panelTitle}>{title}</span>
          <button className={styles.panelClose} onClick={() => setChatOpen(false)}>✕</button>
        </div>
        <div className={styles.chatWrapper}>
          <div className={`${styles.sidebar}${sidebarOpen ? ' ' + styles.sidebarOpen : ''}`}>
            <button className={styles.sidebarToggle} onClick={() => setSidebarOpen(v => !v)}>
              <span>📋 對話記錄</span>
              <span>{sidebarOpen ? '▲' : '▼'}</span>
            </button>
            <ConversationList
              userId={chatUserId}
              type={chatType}
              currentThreadId={currentThreadId}
              onSelectThread={handleSelectThread}
              isCreating={false}
              onCreateNewThread={handleCreateNewThread}
              sidebarMode={true}
            />
          </div>
          <div className={styles.main}>
            <MessageList
              messages={intro && showIntro ? [{ sender: 'bot', text: intro }, ...messages] : messages}
              isLoading={isLoading}
            />
            {error && <div style={{ color: '#f55', padding: '6px 16px', background: '#3a0000' }}>{error}</div>}
            <ScopedChatInput onSend={handleSendMessage} isLoading={isLoading} unitId={unitId} allNoun={allNoun} />
          </div>
        </div>
      </div>
      <AIFloatingBubble open={chatOpen} onToggle={() => { setChatOpen(v => !v); setSidebarOpen(false); }} />
    </>
  );
}
