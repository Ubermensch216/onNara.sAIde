// @vitest-environment jsdom
/**
 * 공유/공람 탭의 오류 배너.
 *
 * ★ 배너의 "권한 허용"이 실제로 권한을 요청해야 한다. 예전에는 이 탭만 핸들러가 비어 있어
 *   버튼을 눌러도 아무 일도 일어나지 않았다 — 목록이 다른 주소의 iframe에 실려 오는
 *   온나라에서는 브리핑 대상 지정이 여기서 막혔다.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { InboxPanel } from './InboxPanel';
import { closeTaskDraft, useInbox } from '@/lib/inbox/panel';
import { DEFAULT_SETTINGS } from '@/lib/storage/settings';
import type { InboxDoc } from '@/lib/inbox/types';

let root: Root;
const tab = { tabId: 3, url: 'http://onnara.test/main', title: '온나라', active: true };
/** 본문 목록이 실려 오는 다른 주소. 탭 주소만 허용해서는 읽히지 않는다. */
const FRAME_ORIGIN = 'http://onnara.example.go.kr';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useInbox.setState({ docs: [], briefing: null, lastRun: null, location: null, loaded: false, running: false, error: null, focus: null, draft: null, dismissing: null, dismissingKeys: [] });
  document.body.innerHTML = '<div id="fixture"></div>';
  root = createRoot(document.getElementById('fixture')!);
});
afterEach(async () => { await act(() => root.unmount()); vi.unstubAllGlobals(); });

async function settle() {
  for (let i = 0; i < 20; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(node => node.textContent?.includes(label));
  if (!found) throw new Error(`버튼을 찾지 못했다: ${label}`);
  return found as HTMLButtonElement;
}

it('브리핑 대상 지정이 권한으로 막히면 "권한 허용"이 본문 주소까지 요청하고 지정을 다시 시도한다', async () => {
  let granted = false;
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type !== 'CAPTURE_INBOX_LOCATION') return { type: 'ACTIVE_TAB', tab: null };
    return granted
      ? { type: 'INBOX_LOCATION_SAVED', listName: '받은문서' }
      : { type: 'ERROR', error: { code: 'HOST_PERMISSION_REQUIRED', message: `문서 본문이 다른 주소(${FRAME_ORIGIN})에 있어 읽을 권한이 없습니다.`, origins: [FRAME_ORIGIN] } };
  });
  const request = vi.fn(async () => { granted = true; return true; });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, openOptionsPage: vi.fn() },
    permissions: { request, contains: vi.fn(async () => false) },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
  });

  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();

  await act(async () => button('이 화면을 브리핑 대상으로 지정').click());
  await settle();
  expect(document.querySelector('.banner')!.textContent).toContain(FRAME_ORIGIN);

  await act(async () => button('권한 허용').click());
  await settle();

  // 탭 주소와 본문 프레임 주소를 한 번의 대화상자로 함께 요청한다.
  expect(request).toHaveBeenCalledWith({ origins: ['http://onnara.test/*', `${FRAME_ORIGIN}/*`] });
  // 허용한 뒤에는 사용자가 버튼을 다시 찾지 않아도 지정이 이어진다.
  expect(sendMessage.mock.calls.filter(([message]) => message.type === 'CAPTURE_INBOX_LOCATION')).toHaveLength(2);
  expect(useInbox.getState().error).toBeNull();
});

it('내 업무 키워드를 등록하지 않았으면 등록 안내와 설정 열기 단추가 보이고, 등록하면 사라진다', async () => {
  const openOptionsPage = vi.fn();
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: vi.fn(async () => ({ type: 'ACTIVE_TAB', tab: null })), openOptionsPage },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
  });
  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();
  const note = document.querySelector('.inbox-keywords-empty')!;
  expect(note.textContent).toContain('내 업무 키워드가 등록되지 않았습니다');
  expect(note.textContent).toContain('단순 공람');

  await act(async () => button('설정에서 키워드 등록').click());
  expect(openOptionsPage).toHaveBeenCalledTimes(1);

  // 한 글자 키워드는 판정에 쓰이지 않으므로 등록한 것으로 세지 않는다.
  await act(() => root.render(createElement(InboxPanel, { tab, settings: { ...DEFAULT_SETTINGS, briefingKeywords: ['가'] }, onOpenSchedule: vi.fn() })));
  await settle();
  expect(document.querySelector('.inbox-keywords-empty')).not.toBeNull();

  await act(() => root.render(createElement(InboxPanel, { tab, settings: { ...DEFAULT_SETTINGS, briefingKeywords: ['정산'] }, onOpenSchedule: vi.fn() })));
  await settle();
  expect(document.querySelector('.inbox-keywords-empty')).toBeNull();
});

/** 목록에서 읽은 문서 한 건. 본문은 아직 열지 않은 상태다. */
function doc(): InboxDoc {
  return {
    key: 'k1', group: 'g1', title: '정산자료 제출 협조', reportDate: '2026-09-18',
    sender: '부산광역시', department: '감사담당관', hasAttachment: false, readState: 'unread',
    category: 'mine', reason: '키워드', dueDate: '', classifier: 'rule', firstSeenAt: 1, lastSeenAt: 1,
  };
}

it('"일정 등록"은 곧바로 등록하지 않고, 문서가 열람으로 바뀐다는 사실을 먼저 알린다', async () => {
  // ★ 이 확인이 이 흐름의 전부다. 본문을 여는 순간 온나라에 열람 기록이 남고 되돌릴 수 없다.
  const sendMessage = vi.fn(async (message: { type: string }) => ({ type: 'ACTIVE_TAB', tab: null, echo: message.type }));
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, openOptionsPage: vi.fn() },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
  });
  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();
  // 저장소를 쓸 수 없는 시험 환경에서는 화면이 스스로 목록을 비운다. 그 뒤에 한 건을 올린다.
  await act(async () => { useInbox.setState({ docs: [doc()], loaded: true }); });
  await settle();

  await act(async () => button('일정 등록').click());
  await settle();

  expect(useInbox.getState().draft).toMatchObject({ key: 'k1', stage: 'confirm' });
  expect(document.querySelector('.inbox-draft-warn')!.textContent).toContain('열람');
  // 아직 아무것도 열지 않았다.
  expect(sendMessage.mock.calls.some(([message]) => message.type === 'READ_DOCUMENT')).toBe(false);

  // 두 번째 걸음에서야 본문을 연다.
  await act(async () => button('본문을 읽고 일정 제안').click());
  await settle();
  expect(sendMessage.mock.calls.some(([message]) => message.type === 'READ_DOCUMENT')).toBe(true);
});

it('본문을 읽는 동안 화면이 멎어 있지 않다 — 점·막대·흘러간 초가 움직인다', async () => {
  // ★ CPU에서는 이 걸음이 수 분까지 간다. 아무것도 움직이지 않으면 사용자는 고장으로 본다.
  let settleRead = () => {};
  const reading = new Promise<void>(resolve => { settleRead = resolve; });
  const sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type !== 'READ_DOCUMENT') return { type: 'ACTIVE_TAB', tab: null };
    await reading;
    return { type: 'ERROR', error: { code: 'UNKNOWN', message: '중단' } };
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, openOptionsPage: vi.fn() },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
  });

  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();
  await act(async () => { useInbox.setState({ docs: [doc()], loaded: true }); });
  await settle();

  await act(async () => button('일정 등록').click());
  await settle();
  await act(async () => button('본문을 읽고 일정 제안').click());
  await settle();

  expect(useInbox.getState().draft).toMatchObject({ stage: 'working', step: 'read' });
  expect(document.querySelector('.inbox-draft-track .inbox-draft-fill')).not.toBeNull();
  expect(document.querySelector('.inbox-draft-progress .inbox-check-dot')).not.toBeNull();
  // 흘러간 초는 기다린 시간을 말해 준다 — 움직임을 끈 사용자에게는 이것이 유일한 진행 표시다.
  expect(document.querySelector('.inbox-draft-elapsed')!.textContent).toMatch(/^\d+\.\d초$/);

  settleRead();
  await act(async () => { closeTaskDraft(); });
  await settle();
});

it('"넘기기"는 목록에서 읽기처리해 미열람을 열람으로 바꾸고, 그 뒤에 카드를 치운다', async () => {
  const sendMessage = vi.fn(async (message: { type: string; titles?: string[] }) => {
    if (message.type !== 'MARK_DOCUMENTS_READ') return { type: 'ACTIVE_TAB', tab: null };
    return { type: 'DOCUMENTS_MARKED_READ', marked: message.titles, unconfirmed: [], missing: [], dialogs: [] };
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, openOptionsPage: vi.fn() },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
  });
  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();
  await act(async () => { useInbox.setState({ docs: [doc()], loaded: true }); });
  await settle();

  await act(async () => button('넘기기').click());
  await settle();

  expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'MARK_DOCUMENTS_READ', tabId: 3, titles: ['정산자료 제출 협조'] }));
  // 문서를 열지 않는다. 여는 것으로는 열람으로 바뀌지 않았다.
  expect(sendMessage.mock.calls.some(([message]) => message.type === 'READ_DOCUMENT')).toBe(false);
  const saved = useInbox.getState().docs[0]!;
  expect(saved.readState).toBe('read');
  expect(saved.markedReadAt).toBeTypeOf('number');
  expect(saved.dismissedAt).toBeTypeOf('number');
});

it('"넘기기"에서 열람으로 바뀐 것을 확인하지 못하면 카드를 남기고 미열람 그대로 둔다', async () => {
  const sendMessage = vi.fn(async (message: { type: string; titles?: string[] }) =>
    message.type === 'MARK_DOCUMENTS_READ'
      ? { type: 'DOCUMENTS_MARKED_READ', marked: [], unconfirmed: message.titles, missing: [], dialogs: ['처리 권한이 없습니다.'] }
      : { type: 'ACTIVE_TAB', tab: null });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, openOptionsPage: vi.fn() },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
  });
  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();
  await act(async () => { useInbox.setState({ docs: [doc()], loaded: true }); });
  await settle();

  await act(async () => button('넘기기').click());
  await settle();

  const kept = useInbox.getState().docs[0]!;
  expect(kept.readState).toBe('unread');
  expect(kept.dismissedAt).toBeUndefined();
  // 온나라가 알린 글을 그대로 보인다.
  expect(document.querySelector('.banner')!.textContent).toContain('처리 권한이 없습니다');
});

function noticeDoc(key: string, title: string): InboxDoc {
  return {
    key, group: `g-${key}`, title, reportDate: '2026-09-18',
    sender: '부산광역시', department: '총무과', hasAttachment: false, readState: 'unread',
    category: 'notice', reason: '단순 공람', dueDate: '', classifier: 'rule', firstSeenAt: 1, lastSeenAt: 1,
  };
}

it('단순 공람 문서를 선택하여 한 번에 넘길 수 있고, 내 업무 문서는 건드리지 않는다', async () => {
  const sendMessage = vi.fn(async (message: { type: string; titles?: string[] }) =>
    message.type === 'MARK_DOCUMENTS_READ'
      ? { type: 'DOCUMENTS_MARKED_READ', marked: message.titles, unconfirmed: [], missing: [], dialogs: [] }
      : { type: 'ACTIVE_TAB', tab: null });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, openOptionsPage: vi.fn() },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
  });

  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();
  await act(async () => {
    useInbox.setState({
      docs: [
        doc(),
        noticeDoc('n1', '단순 공람 안내 1'),
        noticeDoc('n2', '단순 공람 안내 2'),
        noticeDoc('n3', '단순 공람 안내 3'),
      ],
      loaded: true,
    });
  });
  await settle();

  // 단순 공람 카드에만 선택 체크박스가 생긴다(내 업무 문서 제외).
  const itemChecks = [...document.querySelectorAll<HTMLInputElement>('.inbox-item-check')];
  expect(itemChecks).toHaveLength(3);
  expect(button('선택 넘기기').disabled).toBe(true);

  // 2건 선택 → 확인 단계 → 실행
  await act(async () => { itemChecks[0]!.click(); itemChecks[2]!.click(); });
  await settle();
  expect(button('선택 넘기기 (2)').disabled).toBe(false);

  await act(async () => button('선택 넘기기 (2)').click());
  await settle();
  // 확인 전에는 아직 읽기처리를 보내지 않는다.
  expect(sendMessage.mock.calls.some(([m]) => m.type === 'MARK_DOCUMENTS_READ')).toBe(false);
  expect(document.querySelector('.inbox-bulk-confirm')!.textContent).toContain('2건');

  await act(async () => button('2건 넘기기').click());
  await settle();

  expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'MARK_DOCUMENTS_READ',
    tabId: 3,
    titles: ['단순 공람 안내 1', '단순 공람 안내 3'],
  }));
  const byKey = new Map(useInbox.getState().docs.map(item => [item.key, item]));
  expect(byKey.get('k1')!.dismissedAt).toBeUndefined();
  expect(byKey.get('n1')!.dismissedAt).toBeTypeOf('number');
  expect(byKey.get('n2')!.dismissedAt).toBeUndefined();
  expect(byKey.get('n3')!.dismissedAt).toBeTypeOf('number');
});

it('단순 공람 "전체 넘기기"는 확인 후 단순 공람 전체를 한 번에 넘기고, 취소하면 실행하지 않는다', async () => {
  const sendMessage = vi.fn(async (message: { type: string; titles?: string[] }) =>
    message.type === 'MARK_DOCUMENTS_READ'
      ? { type: 'DOCUMENTS_MARKED_READ', marked: message.titles, unconfirmed: [], missing: [], dialogs: [] }
      : { type: 'ACTIVE_TAB', tab: null });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, openOptionsPage: vi.fn() },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
  });

  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();
  await act(async () => {
    useInbox.setState({
      docs: [
        doc(),
        noticeDoc('n1', '공지 A'),
        noticeDoc('n2', '공지 B'),
      ],
      loaded: true,
    });
  });
  await settle();

  await act(async () => button('전체 넘기기 (2)').click());
  await settle();
  await act(async () => button('취소').click());
  await settle();
  expect(sendMessage.mock.calls.some(([m]) => m.type === 'MARK_DOCUMENTS_READ')).toBe(false);

  await act(async () => button('전체 넘기기 (2)').click());
  await settle();
  await act(async () => button('2건 넘기기').click());
  await settle();

  expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'MARK_DOCUMENTS_READ',
    tabId: 3,
    titles: ['공지 A', '공지 B'],
  }));
  const byKey = new Map(useInbox.getState().docs.map(item => [item.key, item]));
  expect(byKey.get('k1')!.dismissedAt).toBeUndefined();
  expect(byKey.get('n1')!.dismissedAt).toBeTypeOf('number');
  expect(byKey.get('n2')!.dismissedAt).toBeTypeOf('number');
});

it('단순 공람 카드의 일정 등록 버튼 우측에 키워드 추가 아이콘 버튼이 있고, 제목 키워드를 복수 선택해 내 업무로 올릴 수 있다', async () => {
  let stored: Record<string, unknown> = { 'saide.settings': { briefingKeywords: ['정산'] } };
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: vi.fn(async () => ({ type: 'ACTIVE_TAB', tab: null })), openOptionsPage: vi.fn() },
    storage: {
      local: {
        get: vi.fn(async () => structuredClone(stored)),
        set: vi.fn(async (next: Record<string, unknown>) => { stored = structuredClone(next); }),
      },
    },
  });

  await act(() => root.render(createElement(InboxPanel, {
    tab, settings: { ...DEFAULT_SETTINGS, briefingKeywords: ['정산'] }, onOpenSchedule: vi.fn(),
  })));
  await settle();
  await act(async () => {
    useInbox.setState({
      docs: [
        doc(),
        noticeDoc('n1', '2027년 상반기 공석 전문직위 전문관 공모 계획 알림'),
        noticeDoc('n2', '2027년 점자발전시행계획 및 2026년 추진 실적 제출 요청'),
        noticeDoc('n3', '전문관 운영 현황 안내'),
      ],
      loaded: true,
    });
  });
  await settle();

  // 내 업무 카드에는 없고, 단순 공람 카드 3건에만 키워드 추가 아이콘 버튼이 있다.
  const openBtns = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="내 업무 키워드 추가"]')];
  expect(openBtns).toHaveLength(3);

  // 일정 등록 버튼 바로 우측에 배치되어 있다.
  const firstNoticeCard = openBtns[0]!.closest('li.inbox-item.notice')!;
  const actions = [...firstNoticeCard.querySelector('.inbox-actions')!.children];
  const registerIdx = actions.findIndex(node => node.textContent?.includes('일정 등록'));
  expect(actions[registerIdx + 1]).toBe(openBtns[0]);

  // 누르면 해당 카드 제목에서 뽑은 키워드 칩이 열리고, 복수 선택 후 등록할 수 있다.
  await act(async () => openBtns[0]!.click());
  await settle();

  const chips = [...firstNoticeCard.querySelectorAll<HTMLButtonElement>('.inbox-kw-chip')];
  expect(chips.map(chip => chip.textContent)).toEqual(['상반기', '공석', '전문직위', '전문관', '공모', '계획', '알림']);
  expect(button('내 업무에 등록').disabled).toBe(true);

  const chip = (label: string) => chips.find(node => node.textContent?.includes(label))!;
  await act(async () => { chip('전문직위').click(); chip('전문관').click(); });
  await settle();
  expect(chip('전문직위').getAttribute('aria-pressed')).toBe('true');
  expect(chip('전문관').getAttribute('aria-pressed')).toBe('true');

  await act(async () => button('내 업무에 등록 (2)').click());
  await settle();

  expect((stored['saide.settings'] as { briefingKeywords: string[] }).briefingKeywords)
    .toEqual(['정산', '전문직위', '전문관']);
  const byKey = new Map(useInbox.getState().docs.map(item => [item.key, item]));
  expect(byKey.get('n1')!.category).toBe('mine');
  expect(byKey.get('n3')!.category).toBe('mine');
  expect(byKey.get('n2')!.category).toBe('notice');
});

it('제목 키워드 선택기에서 짧은 핵심어를 직접 입력해 추가하고 1글자 입력은 안내한다', async () => {
  let stored: Record<string, unknown> = {};
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: vi.fn(async () => ({ type: 'ACTIVE_TAB', tab: null })), openOptionsPage: vi.fn() },
    storage: {
      local: {
        get: vi.fn(async () => structuredClone(stored)),
        set: vi.fn(async (next: Record<string, unknown>) => { stored = structuredClone(next); }),
      },
    },
  });

  await act(() => root.render(createElement(InboxPanel, { tab, settings: DEFAULT_SETTINGS, onOpenSchedule: vi.fn() })));
  await settle();
  await act(async () => {
    useInbox.setState({
      docs: [noticeDoc('n1', '2027년 점자발전시행계획 및 2026년 추진 실적 제출 요청')],
      loaded: true,
    });
  });
  await settle();

  const openBtn = document.querySelector<HTMLButtonElement>('button[aria-label="내 업무 키워드 추가"]')!;
  await act(async () => openBtn.click());
  await settle();

  const input = document.querySelector<HTMLInputElement>('.inbox-kw-input')!;
  const setValue = (value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  await act(async () => { setValue('점'); });
  await act(async () => button('추가').click());
  await settle();
  expect(document.querySelector('.inbox-kw-error')!.textContent).toContain('2글자 이상');

  await act(async () => { setValue('점자'); });
  await act(async () => button('추가').click());
  await settle();
  await act(async () => button('내 업무에 등록 (1)').click());
  await settle();

  expect((stored['saide.settings'] as { briefingKeywords: string[] }).briefingKeywords).toEqual(['점자']);
  expect(useInbox.getState().docs[0]).toMatchObject({ category: 'mine', reason: '내 업무 키워드 "점자"' });
});
