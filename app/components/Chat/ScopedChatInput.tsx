'use client';

import { useSyncExternalStore } from 'react';
import ChatInput from './ChatInput';
import { searchScopeForChat, sermonForChat, sermonNameForChat, setSearchScope, subscribeSermon } from '@/app/lib/selectedSermon';
import styles from './ScopedChatInput.module.css';

interface ScopedChatInputProps {
  onSend: (message: string) => Promise<void>;
  isLoading: boolean;
  unitId: string;
  /** 「全部」搜尋的對象；文件庫不只列表上的文章時用「資料」 */
  allNoun?: string;
}

/** 有文章列表的助手用的輸入框：上方可切換只問選中的這篇，或搜尋全部文章。 */
export default function ScopedChatInput({ onSend, isLoading, unitId, allNoun = '文章' }: ScopedChatInputProps) {
  const hasArticle = useSyncExternalStore(subscribeSermon, () => !!sermonForChat(unitId), () => false);
  const name = useSyncExternalStore(subscribeSermon, () => sermonNameForChat(unitId), () => '');
  const scope = useSyncExternalStore(subscribeSermon, () => searchScopeForChat(unitId), () => 'article' as const);
  const all = scope === 'all';

  return (
    <ChatInput
      onSend={onSend}
      isLoading={isLoading}
      placeholder={!hasArticle ? undefined : all ? `向全部${allNoun}提問...` : '針對這篇提問...'}
    >
      {hasArticle && (
        <div className={styles.bar}>
          <div className={styles.switch} role="group" aria-label="搜尋範圍">
            <button type="button" aria-pressed={!all} onClick={() => setSearchScope('article')}>本篇</button>
            <button type="button" aria-pressed={all} onClick={() => setSearchScope('all')}>全部{allNoun}</button>
          </div>
          <span className={styles.label} aria-live="polite">
            {all ? `搜尋全部${allNoun}，回答會註明出處` : name.replace(/\.[a-z0-9]{2,5}$/i, '')}
          </span>
        </div>
      )}
    </ChatInput>
  );
}
