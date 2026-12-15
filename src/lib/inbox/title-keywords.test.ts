import { expect, it } from 'vitest';
import { extractTitleKeywords, mergeMyWorkKeywords } from './title-keywords';

it('공문 제목에서 공백·괄호·구분 기호를 기준으로 2글자 이상 키워드 후보를 뽑는다', () => {
  expect(extractTitleKeywords('2027년 상반기 공석 전문직위 전문관 공모 계획 알림'))
    .toEqual(['상반기', '공석', '전문직위', '전문관', '공모', '계획', '알림']);

  expect(extractTitleKeywords('2027년 점자발전시행계획 및 2026년 추진 실적 제출 요청'))
    .toEqual(['점자발전시행계획', '추진', '실적', '제출', '요청']);

  expect(extractTitleKeywords('2026년 부산광역시 정부합동감사 관련 법령위반(의심) 사항 추가목록 송부'))
    .toEqual(['부산광역시', '정부합동감사', '관련', '법령위반', '의심', '사항', '추가목록', '송부']);

  expect(extractTitleKeywords('[AI 기반 스마트 감사행정 지원시스템 구축] 준공검사 요청의 건'))
    .toEqual(['AI', '기반', '스마트', '감사행정', '지원시스템', '구축', '준공검사', '요청의']);
});

it('중복·단일 글자·날짜 표기는 걸러내고, 단어 안 하이픈과 버전 표기는 살린다', () => {
  expect(extractTitleKeywords('AI·데이터 기반 e-호조 v2.0 안내 (9. 30.까지) AI'))
    .toEqual(['AI', '데이터', '기반', 'e-호조', 'v2.0', '안내', '까지']);
});

it('제목이 연도·날짜 표기뿐이면 빈 목록 대신 그대로 후보로 남긴다', () => {
  expect(extractTitleKeywords('2026년 12월')).toEqual(['2026년', '12월']);
  expect(extractTitleKeywords('')).toEqual([]);
});

it('기존 키워드 순서를 유지하면서 새 키워드를 정규화 중복 없이 합친다', () => {
  expect(mergeMyWorkKeywords(['예산 편성', '감사'], ['예산편성', '전문직위', '전문관', '가']))
    .toEqual(['예산 편성', '감사', '전문직위', '전문관']);
});
