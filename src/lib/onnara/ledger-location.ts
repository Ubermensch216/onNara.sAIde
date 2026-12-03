/**
 * 온나라 `문서대장 > 문서등록대장` 화면의 위치 기억.
 *
 * ★ 공유/공람 브리핑([lib/inbox/location.ts])과 같은 검증 규칙을 써서
 *   사용자가 문서등록대장을 방문해 `/검색`을 실행한 뒤에는 다른 온나라 화면에서도
 *   백그라운드 작업 탭으로 문서등록대장을 복원해 검색할 수 있게 한다.
 */

import type { DocumentListLocation } from './document-navigation';
import { normalizeInboxLocation, type InboxLocation } from '@/lib/inbox/location';

const KEY = 'saide.docLedgerLocation';

export type DocLedgerLocation = InboxLocation;

export async function loadDocLedgerLocation(): Promise<DocLedgerLocation | null> {
  try {
    return normalizeInboxLocation((await chrome.storage.local.get(KEY))[KEY]);
  } catch {
    return null;
  }
}

export async function saveDocLedgerLocation(
  location: DocumentListLocation,
  listName: string,
): Promise<DocLedgerLocation | null> {
  const entry = normalizeInboxLocation({ location, listName: listName || '문서등록대장', savedAt: Date.now() });
  if (!entry) return null;
  try {
    await chrome.storage.local.set({ [KEY]: entry });
    return entry;
  } catch {
    return null;
  }
}
