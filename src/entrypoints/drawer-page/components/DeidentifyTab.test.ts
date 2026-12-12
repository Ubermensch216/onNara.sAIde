// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DeidentifyTab } from './DeidentifyTab';
import { DEFAULT_SETTINGS } from '@/lib/storage/settings';

let root: Root;
let posted: ReturnType<typeof vi.spyOn>;
const toasts: string[] = [];

// 시험용 가상 정보.
const TITLE = '민원인 홍길동 처리 결과 회신';
const BODY = ['1. 신청인 정보', '  가. 성명: 홍길동', '  나. 주민등록번호: 900101-1234568', '  다. 연락처: 010-1234-5678'].join('\n');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('chrome', { runtime: { id: 'test' }, storage: { local: { get: vi.fn(async () => ({})), set: vi.fn() } } });
  toasts.length = 0;
  posted = vi.spyOn(window, 'postMessage');
  document.body.innerHTML = '<div id="fixture"></div>';
  root = createRoot(document.getElementById('fixture')!);
});

afterEach(async () => {
  await act(() => root.unmount());
  posted.mockRestore();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

const sent = (type: string): any[] => (posted.mock.calls as unknown[][]).map((args) => args[0] as any).filter((m) => m?.type === type);
const button = (label: string | RegExp, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    typeof label === 'string' ? b.textContent?.includes(label) : label.test(b.textContent ?? ''));

async function reply(data: Record<string, unknown>) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin, source: window.parent }));
  });
  await settle();
}

async function mountAndLoad(settings = DEFAULT_SETTINGS) {
  await act(() => root.render(createElement(DeidentifyTab, { settings, onShowToast: (m: string) => toasts.push(m) })));
  await settle();
  const req = sent('DRAFT_GET_BODY_TEXT').at(-1);
  expect(req?.requestId).toBeTruthy();
  await reply({ type: 'DRAFT_BODY_TEXT_RESPONSE', requestId: req.requestId, title: TITLE, text: BODY });
}

async function detectAndDecideAll() {
  await act(async () => button('개인정보 찾기')?.click());
  await settle();
  if (button('한 번에 처리')) {
    await act(async () => button('한 번에 처리')?.click());
    await settle();
  }
  // 남은 미확인은 모두 처리로 정한다.
  for (const li of document.querySelectorAll('li[data-candidate]')) {
    const processBtn = button('처리', li);
    if (processBtn?.getAttribute('aria-pressed') !== 'true') await act(async () => processBtn?.click());
  }
  await settle();
}

describe('DeidentifyTab (비식별화 탭)', () => {
  it('열면 기안기 제목·본문을 불러온다', async () => {
    await mountAndLoad();
    expect(document.querySelector<HTMLInputElement>('#deid-title')?.value).toBe(TITLE);
    expect(document.querySelector<HTMLTextAreaElement>('#deid-body')?.value).toBe(BODY);
  });

  it('1번 칸은 찾기를 마치면 접히고, 눌러서 다시 펼 수 있다', async () => {
    await mountAndLoad();
    const content = () => document.querySelector<HTMLElement>('#deid-step1-content')!;
    const toggle = () => document.querySelector<HTMLElement>('#deid-step1')!.closest('button')!;
    expect(content().hidden).toBe(false);
    await act(async () => button('개인정보 찾기')?.click());
    await settle();
    expect(content().hidden).toBe(true);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().textContent).toContain('본문');
    await act(async () => toggle().click());
    expect(content().hidden).toBe(false);
    // 검토 초기화를 누르면 다시 펼쳐진다.
    await act(async () => toggle().click());
    expect(content().hidden).toBe(true);
    await act(async () => toggle().click());
    await act(async () => button('검토 초기화')?.click());
    expect(content().hidden).toBe(false);
  });

  it('찾은 후보는 미확인으로 시작하고, 모두 정하기 전에는 반영할 수 없다', async () => {
    await mountAndLoad();
    await act(async () => button('개인정보 찾기')?.click());
    await settle();
    const text = document.body.textContent ?? '';
    expect(text).toContain('900101-1234568');
    expect(text).toMatch(/미확인 [1-9]/);
    expect(button('기안기에 반영')).toBeUndefined();
    expect(button(/미확인 \d+건 확인하기/)).toBeDefined();
  });

  it('승인하면 기안기를 다시 읽어 같을 때만 비식별본으로 교체한다', async () => {
    await mountAndLoad();
    await detectAndDecideAll();
    const preview = document.querySelector('[aria-label="비식별본 미리보기"]')?.textContent ?? '';
    expect(preview).not.toContain('900101-1234568');
    expect(preview).not.toContain('홍길동');

    await act(async () => button('기안기에 반영')?.click());
    expect(document.body.textContent).toContain('기안기 비식별본 반영 확인');
    expect(sent('DRAFT_REPLACE_FIELDS')).toHaveLength(0);

    const before = sent('DRAFT_GET_BODY_TEXT').length;
    await act(async () => button('교체하여 반영', document.querySelector('[role="dialog"]')!)?.click());
    await settle();
    const verify = sent('DRAFT_GET_BODY_TEXT');
    expect(verify.length).toBe(before + 1);
    await reply({ type: 'DRAFT_BODY_TEXT_RESPONSE', requestId: verify.at(-1).requestId, title: TITLE, text: BODY });

    const replace = sent('DRAFT_REPLACE_FIELDS');
    expect(replace).toHaveLength(1);
    expect(replace[0].purpose).toBe('deidentify');
    expect(replace[0].body).not.toContain('900101-1234568');
    expect(replace[0].body).toContain('010-****-5678');
    expect(replace[0].title).not.toContain('홍길동');

    await reply({ type: 'DRAFT_REPLACE_FIELDS_RESULT', requestId: replace[0].requestId, success: true, message: '기안기 제목·본문에 비식별본이 반영되었습니다.' });
    expect(toasts.at(-1)).toContain('비식별본이 반영');
  });

  it('불러온 뒤 기안기 내용이 바뀌었으면 교체하지 않는다', async () => {
    await mountAndLoad();
    await detectAndDecideAll();
    await act(async () => button('기안기에 반영')?.click());
    await act(async () => button('교체하여 반영', document.querySelector('[role="dialog"]')!)?.click());
    await settle();
    await reply({ type: 'DRAFT_BODY_TEXT_RESPONSE', requestId: sent('DRAFT_GET_BODY_TEXT').at(-1).requestId, title: TITLE, text: BODY + '\n4. 추가 문단' });
    expect(sent('DRAFT_REPLACE_FIELDS')).toHaveLength(0);
    expect(toasts.at(-1)).toContain('기안기는 바꾸지 않았습니다');
  });

  it('원격 AI 서버 설정이면 AI 추가 탐지를 내놓지 않는다', async () => {
    await mountAndLoad({ ...DEFAULT_SETTINGS, endpoint: 'https://ai.example.go.kr' });
    await act(async () => button('개인정보 찾기')?.click());
    await settle();
    expect(button('AI 추가 탐지')).toBeUndefined();
    expect(document.body.textContent).toContain('AI 추가 탐지는 쓰지 않습니다');
  });

  it('직접 추가한 값은 제목·본문의 모든 자리를 처리 후보로 올린다', async () => {
    await mountAndLoad();
    await act(async () => button('개인정보 찾기')?.click());
    await settle();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="추가할 값"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, '신청인 정보');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button(/^추가$/)?.click());
    await settle();
    expect(toasts.at(-1)).toContain("'신청인 정보' 1곳을 처리 후보로 추가");
  });
});
