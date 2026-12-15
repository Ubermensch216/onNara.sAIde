// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as guards from '@/lib/browser/guards';
import { createSelectionBubble, type SelectionBubbleController } from './selection-bubble';
import { transformTextWithAI } from './bubble-transform';

vi.mock('./bubble-transform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./bubble-transform')>()),
  transformTextWithAI: vi.fn(),
}));

const SENTENCE = '연말정산 업무의 정확성과 신속성을 확보하고자 함.';

let bubble: SelectionBubbleController;
let unbind: () => void;
let ta: HTMLTextAreaElement;

const find = <T extends HTMLElement = HTMLElement>(selector: string) => bubble.element.querySelector<T>(selector)!;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 선택 블럭을 잡아 툴바를 띄운다. */
async function selectText(text: string) {
  ta.value = text;
  ta.focus();
  ta.setSelectionRange(0, text.length);
  document.dispatchEvent(new Event('selectionchange'));
  await wait(220);
}

/** AI가 result를 돌려주는 맞춤법 검사를 실행한다. */
async function runSpellcheck(result: string) {
  vi.mocked(transformTextWithAI).mockResolvedValueOnce(result);
  find('#btnSpellcheck').click();
  await wait(0);
}

function pressEnter() {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  ta.dispatchEvent(event);
  return event;
}

function expectNotice() {
  expect(find('#bubblePreview').style.display).toBe('block');
  expect(find('#previewContent').textContent).toBe('맞춤법 오류가 없습니다.');
  expect(find('#previewApplyActions').style.display).toBe('none');
  expect(find('#previewHint').style.display).toBe('none');
  expect(find('#btnPreviewCopy').style.display).toBe('none');
  expect(find('#btnPreviewCancel').textContent).toBe('닫기');
}

function expectResult(text: string) {
  expect(find('#bubblePreview').style.display).toBe('block');
  expect(find('#previewContent').textContent).toBe(text);
  expect(find('#previewApplyActions').style.display).toBe('');
  expect(find('#previewHint').style.display).toBe('');
  expect(find('#btnPreviewCopy').style.display).toBe('');
  expect(find('#btnPreviewCancel').textContent).toBe('취소');
}

describe('selection-bubble 맞춤법 검사 결과', () => {
  beforeEach(() => {
    vi.spyOn(guards, 'isUserInitiatedEvent').mockReturnValue(true);
    bubble = createSelectionBubble();
    ta = document.createElement('textarea');
    const saveBtn = document.createElement('button');
    saveBtn.textContent = '본문저장';
    document.body.append(bubble.element, ta, saveBtn);
    unbind = bubble.bindEvents(document);
  });

  afterEach(() => {
    unbind();
    bubble.destroy();
    document.body.innerHTML = '';
    vi.mocked(transformTextWithAI).mockReset();
    vi.restoreAllMocks();
  });

  it('결과가 원문과 같으면 적용 버튼 없이 오류 없음 안내만 보여 준다', async () => {
    await selectText(SENTENCE);
    await runSpellcheck(SENTENCE);
    expectNotice();
  });

  it('줄바꿈·앞뒤 공백만 다르면 오류 없음으로 본다', async () => {
    await selectText(SENTENCE.replace('연말정산', '연\n말정산'));
    await runSpellcheck(`${SENTENCE}\n`);
    expectNotice();
  });

  it('안내가 열린 상태의 Enter는 편집기로 넘기지 않고 안내만 닫는다', async () => {
    await selectText(SENTENCE);
    await runSpellcheck(SENTENCE);

    const event = pressEnter();
    await wait(20);

    expect(event.defaultPrevented).toBe(true);
    expect(ta.value).toBe(SENTENCE);
    expect(find('#bubblePreview').style.display).toBe('none');
    expect(bubble.element.style.display).toBe('block');
  });

  it('안내는 마우스·키보드 선택 이벤트에 사라지지 않고 닫기 버튼으로 닫는다', async () => {
    await selectText(SENTENCE);
    await runSpellcheck(SENTENCE);

    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
    await wait(220);
    expectNotice();

    find('#btnPreviewCancel').click();
    expect(find('#bubblePreview').style.display).toBe('none');
  });

  it('띄어쓰기 교정은 결과로 보여 주고 Enter로 대체한다', async () => {
    const wrong = '참여할수 있음.';
    const fixed = '참여할 수 있음.';
    await selectText(wrong);
    await runSpellcheck(fixed);
    expectResult(fixed);

    pressEnter();
    await wait(50);
    expect(ta.value).toBe(fixed);
  });

  it('고친 말은 노란색으로 표시하고 원래 말을 알려 준다', async () => {
    const wrong = '지방정부의 AI 지반 행정 혁신';
    const fixed = '지방정부의 AI 기반 행정 혁신';
    await selectText(wrong);
    await runSpellcheck(fixed);
    expectResult(fixed);

    const marks = Array.from(find('#previewContent').querySelectorAll<HTMLElement>('.saide-diff-added'));
    expect(marks.map(m => m.textContent)).toEqual(['기반']);
    expect(marks[0]!.title).toBe('원래: 지반');
    expect(find('#previewLegend').style.display).toBe('');
    expect(find('#previewLegend').textContent).toContain('1군데');
  });

  it('안내 뒤에 다른 기능을 실행하면 적용 버튼이 다시 나온다', async () => {
    await selectText(SENTENCE);
    await runSpellcheck(SENTENCE);

    find('#btnAutoNumber').click();
    expectResult(`1. ${SENTENCE}`);
  });

  it('문장 다듬기는 결과가 원문과 같아도 기존처럼 적용 방식을 보여 준다', async () => {
    await selectText(SENTENCE);
    vi.mocked(transformTextWithAI).mockResolvedValueOnce(SENTENCE);
    find('button[data-mode="official"]').click();
    await wait(0);
    expectResult(SENTENCE);
  });
});
