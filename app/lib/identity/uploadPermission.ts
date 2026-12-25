import { NextResponse } from 'next/server';
import { SUNDAY_GUIDE_UNITS, findUnitByAssistantId } from '@/app/config/constants';
import { isAdmin } from './admin';
import { getUnitAllowedUploaders } from '@/app/utils/getUnitAllowedUploaders';
import { requireMember, type Identity } from './server';

type Member = Extract<Identity, { kind: 'member' }>;

/**
 * 上傳／轉錄權限：一律需登入會員；指定單位（教會）再要求在該單位的 allowedUploaders 名單中。
 * default 單位（一般牧者助手）維持既有行為：登入會員即可上傳。
 */
export async function canUploadToUnit(identity: Member, unitId?: string | null): Promise<boolean> {
  if (!unitId || unitId === 'default') return true;
  const uploaders = await getUnitAllowedUploaders(unitId);
  return uploaders.includes(identity.userId);
}

export async function requireUploader(
  request: Request,
  unitId?: string | null
): Promise<{ identity: Member } | { response: NextResponse }> {
  const auth = requireMember(request);
  if ('response' in auth) return auth;
  if (!(await canUploadToUnit(auth.identity, unitId))) {
    return { response: NextResponse.json({ success: false, code: 'FORBIDDEN', error: '無權在此單位上傳' }, { status: 403 }) };
  }
  return auth;
}

type UploadTarget = { unitId?: string | null; assistantId?: string | null; vectorStoreId?: string | null };

/**
 * 上傳／生成的目標（助手 + 向量庫）必須屬於該單位，不採信前端帶來的 ID，
 * 否則某教會的上傳者可把檔案寫進別的教會的講章庫。
 * - 未指定單位時由 assistantId 反查（與 upload route 相同）。
 * - 教會單位：須在 allowedUploaders 名單，且 ID 與單位設定完全相同。
 * - default：牧者助手本身任何會員可上傳；其他向量庫（/file-upload 後台）限管理員。
 */
export async function requireUploadTarget(
  request: Request,
  target: UploadTarget
): Promise<{ identity: Member; unitId: string } | { response: NextResponse }> {
  const unitId = target.unitId || findUnitByAssistantId(target.assistantId || undefined);
  const unit = (SUNDAY_GUIDE_UNITS as Record<string, { assistantId: string; vectorStoreId: string }>)[unitId];
  if (!Object.keys(SUNDAY_GUIDE_UNITS).includes(unitId)) {
    return { response: NextResponse.json({ success: false, error: '未知的單位' }, { status: 400 }) };
  }

  const auth = await requireUploader(request, unitId);
  if ('response' in auth) return auth;

  const matches = unit.assistantId === target.assistantId && unit.vectorStoreId === target.vectorStoreId;
  if (matches || (unitId === 'default' && (await isAdmin(auth.identity.userId)))) {
    return { identity: auth.identity, unitId };
  }
  return {
    response: NextResponse.json({ success: false, code: 'FORBIDDEN', error: '上傳目標與單位不符' }, { status: 403 }),
  };
}

/** 可否管理（重新處理）某筆上傳：上傳者本人、管理員，或該教會單位的上傳者。 */
export async function canManageUpload(
  identity: Member,
  unitId: string,
  record: { uploadedBy?: unknown; userId?: unknown; UserId?: unknown }
): Promise<boolean> {
  const owner = record.uploadedBy ?? record.userId ?? record.UserId;
  if (owner != null && String(owner) === identity.userId) return true;
  if (unitId !== 'default') return canUploadToUnit(identity, unitId);
  return isAdmin(identity.userId);
}
