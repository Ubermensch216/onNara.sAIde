// @vitest-environment jsdom
/**
 * '지금 확인' 분류 과정 애니메이션.
 *
 * ★ 실제 판정 결과를 한 건씩 되짚어 보여 주고, 끝나면 갈래별 수를 남긴 뒤 스스로 닫힌다.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { InboxScan } from './InboxScan';
import type { InboxScan as ScanData } from '@/lib/inbox/panel';

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.innerHTML = '<div id="fixture"></div>';
  root = createRoot(document.getElementById('fixture')!);
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const scan: ScanData = {
  id: 1,
  scanned: 10,
  filtered: 2,
  items: [
    { key: 'a', title: '정보화 예산 수요조사', category: 'mine', reason: '내 업무 키워드 "정보화"' },
    { key: 'b', title: '직원 동호회 사진 공모', category: 'notice', reason: '등록한 내 업무 키워드에 걸리지 않았습니다' },
    { key: 'c', title: '청렴 교육 안내', category: 'notice', reason: '등록한 내 업무 키워드에 걸리지 않았습니다' },
  ],
};

const text = () => document.querySelector('.inbox-scan')?.textContent ?? '';

it('목록을 읽는 동안에는 읽는 중이라고 보인다', async () => {
  await act(() => root.render(createElement(InboxScan, { running: true, scan: null, onDone: vi.fn() })));
  expect(text()).toContain('받은문서 목록을 읽는 중');
});

it('판정을 한 건씩 보여 주고, 끝나면 갈래별 수를 남긴 뒤 닫는다', async () => {
  const onDone = vi.fn();
  await act(() => root.render(createElement(InboxScan, { running: false, scan, onDone })));
  expect(text()).toContain('0/3');

  await act(async () => { vi.advanceTimersByTime(300); });
  expect(document.querySelector('.inbox-scan-row.cat-mine')?.textContent).toContain('내 업무 키워드 "정보화"');

  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(text()).toContain('분류 완료 · 새 문서 3건');
  expect(document.querySelector('.inbox-scan-count.cat-mine')?.textContent).toContain('1');
  expect(document.querySelector('.inbox-scan-count.cat-notice')?.textContent).toContain('2');
  expect(text()).toContain('범위 밖 2건은 제외');
  expect(onDone).not.toHaveBeenCalled();

  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(onDone).toHaveBeenCalledTimes(1);
});

it('건너뛰기를 누르면 바로 결과를 보인다', async () => {
  await act(() => root.render(createElement(InboxScan, { running: false, scan, onDone: vi.fn() })));
  const skip = [...document.querySelectorAll('button')].find(node => node.textContent === '건너뛰기')!;
  await act(async () => skip.click());
  expect(text()).toContain('분류 완료');
});
