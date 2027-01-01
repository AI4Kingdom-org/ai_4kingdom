import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';

export interface SermonFile {
  fileName: string;
  sermonTitle?: string | null;
  uploadDate: string;
  fileId: string;
  uploaderId?: string;
}

/**
 * 教會頁的講章列表：先顯示不需登入的公開列表，確認是會員後再換成含「自己上傳者 ID」的列表
 * （用來顯示刪除／改名鈕）。`refresh` 供上傳、刪除後重新讀取，不經 CDN 快取。
 */
export function useSermonList(unitId: string) {
  const { user } = useAuth();
  const memberId = user?.user_id;
  const [allFiles, setAllFiles] = useState<SermonFile[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const started = useRef(0);
  const applied = useRef(0);

  const load = useCallback(async (url: string) => {
    const seq = ++started.current;
    try {
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok || !data.success || !data.records) throw new Error(data.error || '獲取文件記錄失敗');
      // 較早發出、較晚回來的結果不可蓋掉新的
      if (seq < applied.current) return;
      applied.current = seq;
      const sorted = data.records.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setAllFiles(sorted.map((rec: any) => ({
        fileName: rec.fileName || '未命名文件',
        sermonTitle: rec.sermonTitle || null,
        uploadDate: new Date(rec.createdAt).toLocaleDateString('zh-TW'),
        fileId: rec.fileId || '',
        uploaderId: rec.userId || '未知',
      })));
    } catch (err) {
      // 保留畫面上已有的列表
      console.error('讀取講章列表失敗', err);
    } finally {
      setListLoading(false);
    }
  }, []);

  const refresh = useCallback(() => load(`/api/sunday-guide/documents?unitId=${unitId}&allUsers=true`), [load, unitId]);

  useEffect(() => { load(`/api/sunday-guide/public-documents/${unitId}`); }, [load, unitId]);
  useEffect(() => { if (memberId) refresh(); }, [memberId, refresh]);

  return { allFiles, setAllFiles, listLoading, refresh };
}
