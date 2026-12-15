// @vitest-environment jsdom
/**
 * 한글 조합 중 편집기 API 호출 금지 회귀 테스트.
 *
 * 웹기안기는 본문을 캔버스에 그려 DOM 선택이 없으므로, 블럭 메뉴는 HwpCtrl의
 * GetTextFile('TEXT', 'saveblock')로 선택을 읽는다. 이 호출이 타이핑 중에 들어가면
 * 조합 중인 글자가 확정되어 "옌"이 "예ㄴ"으로 갈라진다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSelectionBubble } from './selection-bubble';

const GET_SELECTION = 'DRAFT_MAIN_WORLD_HWP_GET_SELECTION';

let selectedText = '';
let sendMessage: ReturnType<typeof vi.fn>;
let bubble: ReturnType<typeof createSelectionBubble>;
let unbind: () => void;

const editorReads = () => sendMessage.mock.calls.filter(([msg]) => msg?.type === GET_SELECTION).length;
const wait = (ms = 300) => vi.advanceTimersByTimeAsync(ms);

function key(type: 'keydown' | 'keyup', init: KeyboardEventInit & { keyCode?: number }) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { get: () => init.keyCode });
  document.body.dispatchEvent(event);
  return event;
}
const fire = (type: string) => document.body.dispatchEvent(new Event(type, { bubbles: true }));
const selectionChange = () => document.dispatchEvent(new Event('selectionchange'));
const mouse = (type: 'mousedown' | 'mouseup') =>
  document.body.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 200, clientY: 200 }));

beforeEach(() => {
  vi.useFakeTimers();
  selectedText = '';
  sendMessage = vi.fn(async (msg: { type: string }) => (msg.type === GET_SELECTION ? { text: selectedText } : {}));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  document.body.innerHTML = '<button>문서카드</button><button>본문저장</button>';
  bubble = createSelectionBubble();
  document.body.appendChild(bubble.element);
  unbind = bubble.bindEvents(document);
});

afterEach(() => {
  unbind();
  bubble.destroy();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('타이핑 중에는 기안기 선택 영역을 읽지 않는다', () => {
  it('"옌"을 천천히 입력해도(Shift+ㅖ 포함) 편집기 API를 부르지 않는다', async () => {
    // ㅇ
    key('keydown', { key: 'Process', code: 'KeyD', keyCode: 229 });
    fire('compositionstart');
    selectionChange();
    key('keyup', { key: 'd', code: 'KeyD', isComposing: true });
    await wait();
    // Shift + ㅔ = ㅖ. 글자 키를 떼고 Shift를 뗀다.
    key('keydown', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, shiftKey: true, isComposing: true });
    key('keydown', { key: 'Process', code: 'KeyP', keyCode: 229, shiftKey: true, isComposing: true });
    fire('compositionupdate');
    key('keyup', { key: 'P', code: 'KeyP', shiftKey: true, isComposing: true });
    key('keyup', { key: 'Shift', code: 'ShiftLeft', isComposing: true });
    selectionChange();
    await wait();
    expect(editorReads()).toBe(0);
    // ㄴ 받침
    key('keydown', { key: 'Process', code: 'KeyS', keyCode: 229, isComposing: true });
    key('keyup', { key: 's', code: 'KeyS', isComposing: true });
    await wait();
    fire('compositionend');
    selectionChange();
    await wait();
    expect(editorReads()).toBe(0);
  });

  it('composition 이벤트가 안 보여도 keyCode 229·isComposing keyup으로는 읽지 않는다', async () => {
    key('keyup', { key: 'Process', code: 'KeyD', keyCode: 229 });
    await wait();
    key('keyup', { key: 'Shift', code: 'ShiftLeft', isComposing: true });
    await wait();
    expect(editorReads()).toBe(0);
  });

  it('영문·공백·지우기 입력과 그에 따른 selectionchange로도 읽지 않는다', async () => {
    for (const k of ['a', ' ', 'Backspace', 'Enter']) {
      key('keydown', { key: k });
      selectionChange();
      key('keyup', { key: k });
      await wait();
    }
    expect(editorReads()).toBe(0);
  });

  it('본문을 클릭한 직후 곧바로 타이핑하면 예약된 읽기를 버린다', async () => {
    mouse('mousedown');
    mouse('mouseup');
    await wait(50);
    key('keydown', { key: 'Process', code: 'KeyD', keyCode: 229 });
    fire('compositionstart');
    key('keyup', { key: 'd', code: 'KeyD', isComposing: true });
    await wait();
    expect(editorReads()).toBe(0);
  });

  it('읽는 도중 타이핑이 시작되면 다시 시도하지 않는다', async () => {
    mouse('mouseup');
    await wait(160);
    expect(editorReads()).toBe(1);
    key('keydown', { key: 'Process', code: 'KeyD', keyCode: 229 });
    fire('compositionstart');
    await wait();
    expect(editorReads()).toBe(1);
    expect(bubble.element.style.display).toBe('none');
  });
});

describe('블럭 지정 동작은 그대로 읽는다', () => {
  it('마우스로 블럭을 지정하면 뒤이은 selectionchange가 있어도 메뉴가 뜬다', async () => {
    selectedText = '추진 배경 및 필요성';
    mouse('mousedown');
    mouse('mouseup');
    selectionChange();
    await wait();
    expect(editorReads()).toBeGreaterThan(0);
    expect(bubble.element.style.display).toBe('block');
  });

  it('Shift+화살표로 지정하면 Shift를 나중에 떼어도 메뉴가 뜬다', async () => {
    selectedText = '추진 배경';
    key('keydown', { key: 'Shift', shiftKey: true });
    key('keydown', { key: 'ArrowRight', shiftKey: true });
    key('keyup', { key: 'ArrowRight', shiftKey: true });
    key('keyup', { key: 'Shift' });
    await wait();
    expect(bubble.element.style.display).toBe('block');
  });

  it('Ctrl+A와 F3 블럭 모드의 화살표도 읽는다', async () => {
    selectedText = '추진 배경';
    key('keydown', { key: 'a', code: 'KeyA', ctrlKey: true });
    key('keyup', { key: 'a', code: 'KeyA', ctrlKey: true });
    await wait();
    expect(bubble.element.style.display).toBe('block');

    bubble.hide();
    sendMessage.mockClear();
    key('keydown', { key: 'F3' });
    key('keyup', { key: 'F3' });
    key('keydown', { key: 'ArrowRight' });
    key('keyup', { key: 'ArrowRight' });
    await wait();
    expect(editorReads()).toBeGreaterThan(0);
    expect(bubble.element.style.display).toBe('block');
  });

  it('떠 있는 메뉴는 복사·selectionchange에는 남고 타이핑하면 닫힌다', async () => {
    selectedText = '추진 배경';
    mouse('mouseup');
    await wait();
    sendMessage.mockClear();

    selectionChange();
    key('keydown', { key: 'Control', ctrlKey: true });
    key('keydown', { key: 'c', code: 'KeyC', ctrlKey: true });
    key('keyup', { key: 'c', code: 'KeyC', ctrlKey: true });
    key('keyup', { key: 'Control' });
    await wait();
    expect(bubble.element.style.display).toBe('block');

    key('keydown', { key: 'Process', code: 'KeyD', keyCode: 229 });
    expect(bubble.element.style.display).toBe('none');
    expect(editorReads()).toBe(0);
  });

  it('compositionend를 놓쳐도 다음 마우스 지정에서 다시 동작한다', async () => {
    fire('compositionstart');
    selectedText = '추진 배경';
    mouse('mousedown');
    mouse('mouseup');
    await wait();
    expect(bubble.element.style.display).toBe('block');
  });
});
