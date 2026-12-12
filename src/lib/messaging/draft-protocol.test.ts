import { describe, expect, it, vi } from 'vitest';
import {
  isAllowedOriginMatch,
  validDraftHostRequest,
  trustedDraftContent,
  trustedDraftDrawer,
  validBubbleBody,
  isValidTargetRef,
  validatePostMessageEvent,
} from './draft-protocol';

describe('draft-protocol', () => {
  describe('isValidTargetRef', () => {
    it('올바른 TargetRef 객체를 통과시킨다', () => {
      expect(
        isValidTargetRef({
          tabId: 101,
          frameId: 0,
          origin: 'http://onnara.example.go.kr',
          documentKey: 'DOC-12345',
          sessionEpoch: Date.now(),
        })
      ).toBe(true);
    });

    it('필수 필드가 누락된 객체는 거부한다', () => {
      expect(isValidTargetRef({ tabId: 101 })).toBe(false);
      expect(isValidTargetRef(null)).toBe(false);
      expect(isValidTargetRef('string')).toBe(false);
    });
  });

  describe('isAllowedOriginMatch', () => {
    it('포트와 프로토콜이 일치하는 origin을 통과시킨다', () => {
      expect(isAllowedOriginMatch('http://onnara.example.go.kr', 'http://onnara.example.go.kr/some/path')).toBe(true);
      expect(isAllowedOriginMatch('https://onnara.go.kr', 'https://onnara.go.kr')).toBe(true);
    });

    it('프로토콜이나 호스트가 다르면 거부한다', () => {
      expect(isAllowedOriginMatch('http://onnara.example.go.kr', 'https://onnara.example.go.kr')).toBe(false);
      expect(isAllowedOriginMatch('http://onnara.example.go.kr', 'http://attacker.com')).toBe(false);
    });
  });

  describe('validatePostMessageEvent', () => {
    it('origin과 source가 일치할 때 통과시킨다', () => {
      const mockWindow = {} as Window;
      const event = {
        origin: 'http://onnara.example.go.kr',
        source: mockWindow,
        data: { type: 'TEST' },
      } as unknown as MessageEvent;

      expect(validatePostMessageEvent(event, 'http://onnara.example.go.kr', mockWindow)).toBe(true);
    });

    it('origin이 다르면 거부한다', () => {
      const mockWindow = {} as Window;
      const event = {
        origin: 'http://evil.com',
        source: mockWindow,
        data: { type: 'TEST' },
      } as unknown as MessageEvent;

      expect(validatePostMessageEvent(event, 'http://onnara.example.go.kr', mockWindow)).toBe(false);
    });

    it('source 윈도우가 다르면 거부한다', () => {
      const mockWindow1 = {} as Window;
      const mockWindow2 = {} as Window;
      const event = {
        origin: 'http://onnara.example.go.kr',
        source: mockWindow1,
        data: { type: 'TEST' },
      } as unknown as MessageEvent;

      expect(validatePostMessageEvent(event, 'http://onnara.example.go.kr', mockWindow2)).toBe(false);
    });
  });
});

it('확장 ID가 다르거나 불투명한 출처이면 같은 origin으로 인정하지 않는다', () => {
  expect(isAllowedOriginMatch('chrome-extension://saide/drawer-page.html', 'chrome-extension://other')).toBe(false);
  expect(isAllowedOriginMatch('chrome-extension://saide/drawer-page.html', 'chrome-extension://saide')).toBe(true);
  expect(isAllowedOriginMatch('data:text/html,one', 'data:text/html,two')).toBe(false);
  expect(isAllowedOriginMatch('null', 'null')).toBe(false);
});
it('기안기 요청의 제목·본문 상한과 삽입 모드를 검증한다', () => {
  expect(validDraftHostRequest({ type: 'DRAFT_APPLY_TITLE', title: '정상 제목' })).toBe(true);
  expect(validDraftHostRequest({ type: 'DRAFT_APPLY_TITLE', title: 'x'.repeat(501) })).toBe(false);
  expect(validDraftHostRequest({ type: 'DRAFT_PREPARE_INSERT', payload: { text: '본문', mode: 'overwrite' } })).toBe(false);
  expect(validDraftHostRequest({ type: 'UNKNOWN' })).toBe(false);
  // 비식별화 탭은 같은 필드 교체 요청에 purpose를 달아 보낸다. 정해진 값만 받는다.
  expect(validDraftHostRequest({ type: 'DRAFT_REPLACE_FIELDS', body: '비식별본', purpose: 'deidentify' })).toBe(true);
  expect(validDraftHostRequest({ type: 'DRAFT_REPLACE_FIELDS', body: '교정본', purpose: 'spellcheck' })).toBe(true);
  expect(validDraftHostRequest({ type: 'DRAFT_REPLACE_FIELDS', body: '본문', purpose: 'other' })).toBe(false);
});
it('버블 AI가 도구 호출·이미지·과대 입력을 전달하지 못하게 한다', () => {
  const body = { model: 'gemma4:e2b', messages: [{ role: 'user', content: '다듬기' }] };
  expect(validBubbleBody(body)).toBe(true);
  expect(validBubbleBody({ ...body, tools: [] })).toBe(false);
  expect(validBubbleBody({ ...body, messages: [{ role: 'user', content: 'x', images: ['base64'] }] })).toBe(false);
});

it('특권 기안 요청은 실제 기안 탭의 콘텐츠 스크립트 송신자만 통과한다', () => {
  vi.stubGlobal('chrome', { runtime: { id: 'saide' } });
  try {
    const sender = { id: 'saide', url: 'https://onnara.test/editor-frame', tab: { id: 1, url: 'https://onnara.test/bms/dct/addhwpbody.do' } } as chrome.runtime.MessageSender;
    const draftPath = (url: string) => url.endsWith('/bms/dct/addhwpbody.do');
    expect(trustedDraftContent(sender, draftPath)).toBe(true);
    expect(trustedDraftContent({ ...sender, id: 'other' }, draftPath)).toBe(false);
    expect(trustedDraftContent({ ...sender, url: 'chrome-extension://saide/drawer-page.html' }, draftPath)).toBe(false);
    expect(trustedDraftContent({ ...sender, tab: { ...sender.tab, url: 'https://unrelated.test' } as chrome.tabs.Tab }, draftPath)).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it('퇴고 탭의 AI 요청은 기안 탭 안의 확장 프로그램 페이지에서 온 것만 통과한다', () => {
  vi.stubGlobal('chrome', { runtime: { id: 'saide', getURL: (p: string) => `chrome-extension://saide/${p}` } });
  try {
    const draftTab = { id: 1, url: 'https://onnara.test/bms/dct/addhwpbody.do' };
    const sender = { id: 'saide', url: 'chrome-extension://saide/drawer-page.html', tab: draftTab } as chrome.runtime.MessageSender;
    const draftPath = (url: string) => url.endsWith('/bms/dct/addhwpbody.do');
    expect(trustedDraftDrawer(sender, draftPath)).toBe(true);
    expect(trustedDraftDrawer({ ...sender, id: 'other' }, draftPath)).toBe(false);
    // 일반 웹페이지가 보낸 것은 거부
    expect(trustedDraftDrawer({ ...sender, url: 'https://evil.test/page' }, draftPath)).toBe(false);
    // 기안 탭이 아닌 곳(또는 탭 없는 사이드패널)에 있는 확장 페이지는 거부
    expect(trustedDraftDrawer({ ...sender, tab: { id: 2, url: 'https://unrelated.test' } as chrome.tabs.Tab }, draftPath)).toBe(false);
    expect(trustedDraftDrawer({ ...sender, tab: undefined }, draftPath)).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});
