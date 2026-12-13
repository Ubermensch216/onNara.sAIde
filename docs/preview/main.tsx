/** Actual application components, isolated browser API fixtures and sample data.
 * Documentation-only UI capture harness for onNara.sAIde.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_SETTINGS } from '@/lib/storage/settings';
import '@/entrypoints/drawer-page/style.css';

const mode = new URLSearchParams(location.search).get('view') || 'panel';
window.addEventListener('unhandledrejection', event => {
  document.getElementById('root')!.textContent = String(event.reason?.stack || event.reason);
});
window.addEventListener('error', event => {
  document.getElementById('root')!.textContent = event.message;
});

const sampleTab = {
  tabId: 1,
  url: 'https://onnara.saas.gcloud.go.kr/bms/dctlist/act_wil.do',
  title: '온나라 전자문서시스템 - 접수대기함',
  active: true,
};

const listeners = new Set<Function>();
const now = Date.now();

const samplePresets = [
  {
    id: 'preset-1',
    label: '공문 핵심요약 (보고서형)',
    slash: '공문요약',
    template: '수신된 공문의 추진 목적, 핵심 내용, 우리 과 조치사항을 1장 보고서 형태로 요약해줘.',
    needs: 'page',
  },
  {
    id: 'preset-2',
    label: '조치사항 도출 (기한·할일)',
    slash: '조치사항',
    template: '공문에서 우리 과가 이행해야 할 세부 업무, 제출물, 마감 기한 및 제출처를 표로 정리해줘.',
    needs: 'page',
  },
  {
    id: 'preset-3',
    label: '회신문 초안 작성',
    slash: '회신초안',
    template: '본 수신 공문에 대한 회신 기안문 초안을 표준 공문서 서식(관련 근거, 검토 의견, 붙임)에 맞게 작성해줘.',
    needs: 'page',
  },
  {
    id: 'preset-4',
    label: '기안문 교정 및 린터',
    slash: '공문교정',
    template: '기안문의 맞춤법, 띄어쓰기, 행정용어 순화 및 어색한 표현을 교정하고 전후 대비표를 작성해줘: {{selection}}',
    needs: 'selection',
  },
];

const sampleMemoryRows = [
  {
    id: 1,
    url: 'https://onnara.saas.gcloud.go.kr/bms/dctenf/view.do?docId=2026-00123',
    title: '2026년도 인공지능 행정업무 시범사업 추진계획 알림 (행정안전부)',
    text: '행정안전부 디지털정부혁신과 주관 온나라 연계 AI 어시스턴트 시범 사업 추진 계획. 제출기한 2026년 10월 15일 18시까지.',
    chunk: 0,
    vector: new Float32Array(1024).fill(0.1),
    model: 'bge-m3:latest',
    visitedAt: now - 3600 * 1000 * 2,
  },
  {
    id: 2,
    url: 'https://onnara.saas.gcloud.go.kr/bms/dctenf/view.do?docId=2026-00124',
    title: '2026년도 지자체 정보화예산 편성 및 집행지침 알림 (행정안전부)',
    text: '디지털 플랫폼 정부 구현을 위한 정보화 예산 효율적 집행 및 클라우드 전환 가이드라인.',
    chunk: 0,
    vector: new Float32Array(1024).fill(0.1),
    model: 'bge-m3:latest',
    visitedAt: now - 3600 * 1000 * 24,
  },
  {
    id: 3,
    url: 'https://onnara.saas.gcloud.go.kr/bms/dctenf/view.do?docId=2026-00125',
    title: '공공데이터 개방 및 품질진단 지원사업 수요조사 안내 (디지털플랫폼정부위원회)',
    text: '공공기관 보유 데이터 개방 및 연계 표준화 지원 수요조사 제출 안내.',
    chunk: 0,
    vector: new Float32Array(1024).fill(0.1),
    model: 'bge-m3:latest',
    visitedAt: now - 3600 * 1000 * 48,
  },
  {
    id: 4,
    url: 'https://onnara.saas.gcloud.go.kr/bms/dctenf/view.do?docId=2026-00126',
    title: '행정전자서명(GPKI) 보안 강화 및 정기 점검 안내 (국가정보자원관리원)',
    text: 'GPKI 인증서 알고리즘 전환 및 온나라 연계 보안 필터 점검 가이드.',
    chunk: 0,
    vector: new Float32Array(1024).fill(0.1),
    model: 'bge-m3:latest',
    visitedAt: now - 3600 * 1000 * 72,
  },
];

/** 브리핑 설정 화면의 "보관 현황" 수치를 만들기 위한 표본. */
const briefingSettingsDocs = Array.from({ length: 38 }, (_, i) => ({
  key: `doc-${i}`,
  briefedAt: i < 26 ? now - i * 3600000 : undefined,
  firstSeenAt: now - i * 86400000,
}));

const data: Record<string, unknown> = {
  'saide.settings': {
    ...DEFAULT_SETTINGS,
    theme: 'light',
    locale: 'ko',
    warmupOnOpen: false,
    briefingEnabled: true,
    model: 'gemma4:e2b',
    endpoint: 'http://localhost:11434',
    numCtx: 4096,
  },
  'saide.presets': samplePresets,
  'saide.onboardingSeen': 1,
  'saide.inboxLocation': {
    location: {
      url: 'https://onnara.saas.gcloud.go.kr/bms/dctshr/act_rcv.do',
      framePath: [0],
      listName: '공유/공람 > 받은문서',
      form: { searchPeriod: '1M', searchGubun: 'all' },
    },
    listName: '공유/공람 > 받은문서',
    origin: 'https://onnara.saas.gcloud.go.kr',
    savedAt: now - 86400000 * 3,
  },
  'saide.lastBackupAt': now - 86400000 * 5,
  'saide.automation.history': [
    {
      id: 'job-1',
      title: '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
      status: 'completed',
      downloadId: 101,
      filename: '붙임1_2026_AI행정업무_추진계획.hwp',
      fileSize: 1420000,
      createdAt: now - 60000,
      completedAt: now - 45000,
    },
    {
      id: 'job-2',
      title: '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
      status: 'completed',
      downloadId: 102,
      filename: '붙임2_시범사업_수요조사서_양식.hwpx',
      fileSize: 345000,
      createdAt: now - 45000,
      completedAt: now - 30000,
    },
    {
      id: 'job-3',
      title: '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
      status: 'completed',
      downloadId: 103,
      filename: '붙임3_보안서약서.pdf',
      fileSize: 480000,
      createdAt: now - 30000,
      completedAt: now - 15000,
    },
  ],
};

/* ── 업무계획 표본: AI 탭 카드(workplan-chat)와 기안 코파일럿으로 넘어온 회신 준비(drafter-workplan) ── */
const workPlanSource = [
  '제목 2026년도 스마트 행정 혁신사업 수요조사 회신 요청',
  '1. 관련: 행정안전부 디지털정부혁신실-1234(2026. 9. 25.)',
  '2. 스마트 행정 혁신사업 수요를 다음과 같이 조사하오니 회신하여 주시기 바랍니다.',
  '가. 제출 기한: 2026. 10. 15.(목) 18:00까지 제출하여 주시기 바랍니다.',
  '나. 제출 서식: 별지 제2호 서식에 사업별 예산과 추진 일정을 작성하고 담당자 연락처를 기재한다.',
  '3. 신청 대상은 관내 소재 기업으로 한정하며 개인은 신청할 수 없다.',
  '4. 문의: 디지털정부혁신실 김OO(044-205-0000)',
].join('\n');
const workPlanSample = {
  summary: '관내 스마트 행정 혁신사업의 예산·추진 일정을 취합해 회신 요청',
  requester: '행정안전부 디지털정부혁신실',
  requestType: '회신·제출' as const,
  actions: [{ task: '사업별 예산·추진 일정 취합 후 회신', evidence: '스마트 행정 혁신사업 수요를 다음과 같이 조사하오니 회신하여 주시기 바랍니다.' }],
  deliverables: ['별지 제2호 서식'],
  deadlines: [{ date: '2026. 10. 15.', what: '수요조사 회신', evidence: '제출 기한: 2026. 10. 15.(목) 18:00까지 제출하여 주시기 바랍니다.' }],
  contact: '디지털정부혁신실 김OO(044-205-0000)',
  conditions: [{ text: '관내 기업 한정(개인 제외)', evidence: '신청 대상은 관내 소재 기업으로 한정하며 개인은 신청할 수 없다.' }],
  requirements: [
    { item: '별지 제2호 서식', evidence: '별지 제2호 서식에 사업별 예산과 추진 일정을 작성하고 담당자 연락처를 기재한다.' },
    { item: '담당자 연락처', evidence: '별지 제2호 서식에 사업별 예산과 추진 일정을 작성하고 담당자 연락처를 기재한다.' },
    { item: '산출근거', evidence: '산출근거를 붙임으로 제출한다.' },
  ],
};
if (mode === 'drafter-workplan') {
  const { buildWorkPlanHandoff } = await import('@/lib/ai/work-plan');
  data['saide.workPlanHandoff'] = { ...buildWorkPlanHandoff('2026년도 스마트 행정 혁신사업 수요조사 회신 요청', workPlanSample, workPlanSource), sentAt: now };
}

/* ── TONGDAL.ai 연동 표본(knowledge 모드) ── */
const knowledgeMode = mode.startsWith('knowledge') || mode === 'options-tongdal';
if (knowledgeMode) {
  data['saide.tongdal'] = { baseUrl: 'http://127.0.0.1:47821', token: 'p'.repeat(43), clientId: 'preview', scopes: ['read'], pairedAt: now - 86400000 };
}
const tongdalHits = [
  {
    sourceDocumentId: 'doc_plan', title: '2026년 AI 행정 시범사업 추진계획', fileName: '2026_AI시범사업_추진계획.hwpx',
    relativePath: 'raw/2026/2026_AI시범사업_추진계획.hwpx', sectionPath: 'Ⅲ. 추진 일정', pageStart: 4, pageEnd: 5,
    text: '수요조사는 9월 22일까지 온나라 회신으로 받는다. 선정 결과는 10월 둘째 주에 통보하며, 선정 기관은 11월부터 3개월간 시범 운영한다. 소요 예산은 기관당 2,000만 원 이내로 한다.',
    truncated: false, score: 0.0327,
  },
  {
    sourceDocumentId: 'doc_2025', title: '2025년 정보화 시범사업 결과보고', fileName: '2025_시범사업_결과보고.pdf',
    relativePath: 'raw/2025/2025_시범사업_결과보고.pdf', sectionPath: '2. 추진 실적', pageStart: 2, pageEnd: 2,
    text: '작년 시범사업은 4개 부서가 참여했으며 수요조사 회신 누락으로 1개 부서가 재접수했다. 보안서약서 누락이 가장 흔한 반려 사유였다.',
    truncated: false, score: 0.0301,
  },
  {
    sourceDocumentId: 'doc_guide', title: '정보보안 업무 처리지침(2026 개정)', fileName: '정보보안_처리지침_2026.pdf',
    relativePath: 'raw/지침/정보보안_처리지침_2026.pdf', sectionPath: '제12조 외부 서비스 이용', pageStart: 9, pageEnd: 9,
    text: '외부 AI 서비스에 업무자료를 입력하려면 사전에 보안성 검토를 거쳐야 하며, 개인정보가 포함된 자료는 입력할 수 없다.',
    truncated: false, score: 0.0288,
  },
  {
    sourceDocumentId: 'doc_law', title: '공공감사에 관한 법률', fileName: '공공감사에 관한 법률(법률)(제21065호)(20260102).pdf',
    relativePath: 'raw/공공감사에 관한 법률(법률)(제21065호)(20260102).pdf', sectionPath: '제1조(목적)', pageStart: 1, pageEnd: 1,
    text: '이 법은 공공기관의 자체감사에 관한 기본적인 사항과 효율적인 감사체계의 확립에 필요한 사항을 규정한다.',
    truncated: false, score: 0.0271,
  },
];

const event = { addListener() {}, removeListener() {} };
Object.assign(window, { chrome: {
  storage: {
    local: {
      async get(key: string) { return { [key]: data[key] }; },
      async set(patch: Record<string, unknown>) {
        const changes = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { newValue: v }]));
        Object.assign(data, patch);
        listeners.forEach(fn => fn(changes, 'local'));
      },
    },
    onChanged: { addListener(fn: Function) { listeners.add(fn); }, removeListener(fn: Function) { listeners.delete(fn); } },
  },
  runtime: {
    onMessage: event,
    async sendMessage(msg: unknown) {
      const type = (msg as { type?: string })?.type;
      if (type === 'EXTRACT_PAGE') {
        return {
          type: 'PAGE_EXTRACTED',
          payload: {
            title: '온나라 2.0 접수대기함',
            url: sampleTab.url,
            text: '온나라 2.0 접수대기함 목록 15건 중 3건 선택됨.',
            charCount: 2400,
            truncated: false,
            keptRatio: 1,
            estimatedTokens: 1200,
            method: 'onnara-document-list',
            extractedAt: now,
            structuredData: {
              listName: '온나라 2.0 접수대기함 (받은문서)',
              rows: Array(15).fill(null).map((_, i) => ({ title: `문서 ${i + 1}`, selected: i < 3 })),
              selectedTitles: [
                '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
                '2026년도 지자체 정보화예산 편성 및 집행지침 알림',
                '공공데이터 개방 및 품질진단 지원사업 수요조사 안내',
              ],
            },
          },
        };
      }
      return { type: 'ACTIVE_TAB', tab: sampleTab };
    },
    openOptionsPage() { location.href = '/?view=options'; },
  },
  permissions: {
    async getAll() { return { origins: ['http://localhost:11434/*'] }; },
    // 분석 확인 카드 화면은 사이트 접근이 허락된 상태여야 카드까지 간다.
    async contains() { return mode === 'analysis-confirm'; },
    async request() { return mode === 'analysis-confirm'; },
    async remove() { return false; },
  },
} });

// Explicitly simulated health.
window.fetch = async (input) => {
  const url = String(input);
  const models = [
    { name: 'gemma4:e2b', model: 'gemma4:e2b', capabilities: ['completion', 'tools', 'thinking'] },
    { name: 'bge-m3:latest', model: 'bge-m3:latest', capabilities: ['embedding'] },
  ];
  if (url.endsWith('/api/version')) return Response.json({ version: '0.34.1' });
  if (url.endsWith('/api/tags')) return Response.json({ models });
  if (url.endsWith('/api/ps')) return Response.json({ models: [{ name: 'gemma4:e2b', size_vram: 2800000000 }] });
  if (url.includes('/bridge/v1/')) {
    const path = new URL(url).pathname;
    if (path.endsWith('/status')) {
      return Response.json({
        apiVersion: 1, app: { name: 'TONGDAL.ai', version: '1.0.0-beta' }, paired: true, scopes: ['read'],
        knowledgeSpace: { connected: true, name: 'second_brain' }, engine: { state: 'ready', message: null },
        indexing: { queueLength: 2, isProcessing: true, currentFile: '2026_예산편성지침.pdf' },
        ollama: { state: 'ready', missingModels: [] }, documents: { total: 128, indexed: 126, failed: 0 },
      });
    }
    if (path.endsWith('/search')) return Response.json({ results: tongdalHits, searchMode: 'hybrid' });
    if (path.endsWith('/shelves')) {
      return Response.json({ shelves: [
        { id: 'cat_ai', parentId: null, name: 'AI·정보화 사업', description: '', documentCount: 24 },
        { id: 'cat_sec', parentId: null, name: '보안·지침', description: '', documentCount: 11 },
        { id: 'cat_budget', parentId: null, name: '예산', description: '', documentCount: 17 },
      ] });
    }
    const documentMatch = /\/documents\/([^/]+)$/.exec(path);
    if (documentMatch) {
      const hit = tongdalHits.find(item => item.sourceDocumentId === documentMatch[1]) ?? tongdalHits[0]!;
      return Response.json({
        document: {
          id: hit.sourceDocumentId, title: hit.title, shelfId: 'cat_ai', shelfName: 'AI·정보화 사업', documentType: '계획서',
          status: 'active', createdAt: now / 1000, updatedAt: now / 1000,
          metadata: { project: 'AI 행정 시범사업', year: 2026, organizations: ['행정안전부'], topics: ['시범사업'], importance: '높음' },
          versions: [{ versionLabel: 'v2', isCurrent: true, relativePath: hit.relativePath, size: 482133, ext: '.hwpx', contentHash: 'abc', createdAt: now / 1000 }],
        },
        text: { content: `${hit.title}

${hit.sectionPath}
${hit.text}

(이하 생략)`, truncated: true, indexed: true },
      });
    }
    if (path.endsWith('/documents')) {
      return Response.json({ total: 3, offset: 0, limit: 30, documents: tongdalHits.map(hit => ({
        id: hit.sourceDocumentId, title: hit.title, shelfId: 'cat_ai', shelfName: 'AI·정보화 사업', documentType: '계획서',
        status: 'active', updatedAt: now / 1000,
        metadata: { project: null, year: 2026, organizations: [], topics: [], importance: '보통' },
        current: { versionLabel: 'v1', relativePath: hit.relativePath, size: 1000, ext: '.pdf' },
      })) });
    }
    if (path.endsWith('/open')) return Response.json({ opened: true });
  }
  throw new Error('문서 미리보기에서는 모델 호출과 외부 요청을 지원하지 않습니다.');
};

if (!mode.startsWith('onnara-')) {
  const badge = document.createElement('div');
  badge.textContent = '사용 설명용 예시 · 온나라 sAIde 실제 UI / 샘플 데이터';
  badge.style.cssText = 'position:fixed;bottom:0;left:0;right:0;background:#0d2f81;color:#fff;text-align:center;font:12px sans-serif;padding:7px;z-index:9999;box-shadow:0 -1px 3px rgba(0,0,0,0.3)';
  document.body.append(badge);
}

const OPTION_VIEWS = ['memory', 'presets', 'briefing'];
if (!mode.startsWith('options') && !OPTION_VIEWS.includes(mode) && !mode.startsWith('onnara-')) {
  document.getElementById('root')!.style.height = 'calc(100% - 30px)';
}

if (mode.startsWith('options') || OPTION_VIEWS.includes(mode)) {
  await import('@/entrypoints/options/style.css');
  if (mode === 'memory') {
    const { db } = await import('@/lib/storage/db');
    Object.defineProperty(db.table('pageVectors'), 'toArray', {
      value: async () => sampleMemoryRows,
    });
    const { MemoryPanel } = await import('@/entrypoints/options/MemoryPanel');
    createRoot(document.getElementById('root')!).render(<div className="wrap"><MemoryPanel /></div>);
  } else if (mode === 'briefing') {
    const { db } = await import('@/lib/storage/db');
    Object.defineProperty(db.inboxDocs, 'toArray', { value: async () => briefingSettingsDocs });
    const { InboxSettings } = await import('@/entrypoints/options/InboxSettings');
    const { DEFAULT_SETTINGS: base } = await import('@/lib/storage/settings');
    type SettingsShape = typeof base;
    function BriefingSettingsDemo() {
      const [s, setS] = React.useState<SettingsShape>({
        ...base,
        briefingEnabled: true,
        briefingScope: 'keywords',
        briefingKeywords: ['정보화', '예산', '인공지능', '수요조사'],
        briefingExcludeKeywords: ['동호회', '경조사'],
      });
      return <InboxSettings s={s} patch={next => setS(prev => ({ ...prev, ...next }))} />;
    }
    createRoot(document.getElementById('root')!).render(<div className="wrap"><BriefingSettingsDemo /></div>);
  } else if (mode === 'presets') {
    const { PresetEditor } = await import('@/entrypoints/options/PresetEditor');
    createRoot(document.getElementById('root')!).render(<div className="wrap"><PresetEditor /></div>);
  } else if (mode === 'options-tongdal') {
    const { TongdalSettings } = await import('@/entrypoints/options/TongdalSettings');
    function TongdalSettingsDemo() {
      const [grounding, setGrounding] = React.useState(DEFAULT_SETTINGS.knowledgeGrounding);
      return <TongdalSettings grounding={grounding} onGrounding={setGrounding} />;
    }
    createRoot(document.getElementById('root')!).render(<div className="wrap"><TongdalSettingsDemo /></div>);
  } else {
    const { default: OptionsApp } = await import('@/entrypoints/options/OptionsApp');
    createRoot(document.getElementById('root')!).render(<OptionsApp />);
    // 설정은 한 장짜리 긴 화면이다. 구역별 캡처는 그 구역 앞의 구역을 숨겨 맨 위로 올린다.
    // (헤드리스 --screenshot은 스크롤한 위치를 그리지 못해 빈 화면이 찍힌다.)
    const OPTION_SECTION: Record<string, string> = {
      'options-agent': '에이전트',
      'options-alerts': '기한 알림',
      'options-access': '페이지 접근',
      'options-nunchi': '눈치코치 연동',
    };
    const heading = OPTION_SECTION[mode];
    if (heading) {
      const scrollTo = (tries = 0) => {
        const h2 = [...document.querySelectorAll('h2')].find(h => h.textContent?.trim() === heading);
        if (!h2) {
          if (tries < 40) setTimeout(() => scrollTo(tries + 1), 100);
          return;
        }
        // 모든 구역을 담은 상자를 찾고, 대상 구역 앞의 구역(제목 h2가 든 것)만 숨긴다. 머리말은 남긴다.
        let container: Element = document.querySelector('h2')!;
        while (container.parentElement && !container.contains(h2)) container = container.parentElement;
        let block: Element = h2;
        while (block.parentElement && block.parentElement !== container) block = block.parentElement;
        let sib = block.previousElementSibling;
        while (sib) {
          if (sib.querySelector('h2') || sib.tagName === 'H2') (sib as HTMLElement).style.display = 'none';
          sib = sib.previousElementSibling;
        }
      };
      setTimeout(() => scrollTo(), 1200);
    }
  }

} else if (['drafter', 'drawer', 'templates', 'templates-format', 'drafter-refs', 'drafter-review', 'drafter-review-block', 'onnara-drafter-sidecar', 'knowledge-drafter', 'drafter-workplan', 'drafter-deidentify', 'drafter-deidentify-result'].includes(mode)) {
  await import('@/entrypoints/drawer-page/style.css');
  if (mode === 'templates-format') {
    // 서식 파일에서 가져온 서식(본문 서식 포함)을 하나 넣어 두고, 수정 창을 연 화면을 찍는다.
    const { BUILTIN_TEMPLATES } = await import('@/lib/onnara/draft-templates');
    const { buildTemplateFormat } = await import('@/lib/template-format');
    const ch = (sizePt: number, bold = false) => ({ font: '휴먼명조', sizePt, bold, spacingPct: -5, ratioPct: 100 });
    const pa = (leftPt: number, indentPt: number, beforePt = 0) => ({ lineSpacingPct: 160, beforePt, afterPt: 0, leftPt, indentPt, align: 'justify' as const });
    const format = buildTemplateFormat({
      paras: [
        { text: '□ 추진 배경', char: ch(16, true), para: pa(0, 0, 10) },
        { text: ' ○ 인공지능 행정업무 시범사업 추진계획에 따른 행정 효율성 제고', char: ch(15), para: pa(10, -10, 6) },
        { text: '  - 온나라 전자문서 시스템과 연계한 맞춤형 지원', char: ch(14), para: pa(20, -8) },
        { text: '□ 추진 계획', char: ch(16, true), para: pa(0, 0, 10) },
        { text: ' ○ 부서별 공문서 검토 및 조치사항 도출 자동화', char: ch(15), para: pa(10, -10, 6) },
        { text: '  - 시범 부서 선정 및 의견 수렴', char: ch(14), para: pa(20, -8) },
      ],
      tables: [],
      page: { widthMm: 210, heightMm: 297, marginMm: { top: 20, bottom: 15, left: 20, right: 20 } },
      bodyFieldUsed: false,
      notes: [],
    }, { fileName: '부서_업무보고_양식.hwpx', kind: 'hwpx', sha256: 'sample', importedAt: now - 3600000 });
    data['saide.draft_templates'] = [
      ...JSON.parse(JSON.stringify(BUILTIN_TEMPLATES)),
      {
        id: 'custom-format-1', title: '부서 업무보고 양식 서식', documentType: '업무보고',
        description: "'부서_업무보고_양식.hwpx'에서 가져온 서식", sections: format.headings,
        format, createdAt: now - 3600000, updatedAt: now - 3600000,
      },
    ];
  }
  const { DrawerApp } = await import('@/entrypoints/drawer-page/DrawerApp');
  const { db } = await import('@/lib/storage/db');

  const sampleUserRefs = [
    {
      id: 'ref-docx-01',
      name: '2026_지자체_정보화예산_편성지침.docx',
      format: 'docx' as const,
      size: 480000,
      contentHash: 'hash-docx-sample-1',
      role: 'fact' as const,
      text: '[1쪽]\n2026년도 지자체 정보화예산 편성 및 집행지침\n제3조(소요예산)...',
      pages: 4,
      warnings: [],
      memo: '예산 집행 가이드라인 및 관련 법령 조항 반영',
      codeFacts: {
        dates: [{ text: '2026-10-15', sentence: '예산 편성 의견 제출: 2026년 10월 15일까지', due: true, page: 2 }],
        amounts: [{ text: '1억 5천만원', sentence: '시범사업 지자체별 매칭 예산 1억 5천만원 이내', page: 3 }],
        laws: [{ text: '「전자정부법」 제35조', sentence: '근거: 「전자정부법」 제35조 및 지침 제4조', page: 1 }],
        docNumbers: ['행정안전부-2048'],
        attachments: ['편성 가이드 1부'],
        contacts: ['044-205-1111'],
        outline: ['1. 총칙', '2. 정보화 예산 편성 기준', '3. 집행 및 정산 지침'],
      },
      analysis: {
        version: 1,
        role: 'fact' as const,
        model: 'gemma4:e2b',
        analyzedAt: now - 2400000,
        fact: {
          purpose: '디지털 플랫폼 정부 구현을 위한 지자체 정보화 예산 효율적 집행 및 클라우드 AI 전환 지원',
          schedules: [
            { text: '2026-10-15', due: true, sentence: '예산 편성 의견 제출: 2026년 10월 15일까지', verified: true },
          ],
          amounts: [
            { text: '1억 5천만원', sentence: '시범사업 지자체별 매칭 예산 1억 5천만원 이내', verified: true },
          ],
          actions: ['시범사업 예산 매칭 계획 수립 및 3분기 집행 점검표 제출'],
          laws: [
            { text: '「전자정부법」 제35조', sentence: '근거: 「전자정부법」 제35조 및 지침 제4조', verified: true },
          ],
          summary: '지자체별 시범사업 매칭 예산 기준 및 10월 15일까지의 의견 제출 일정 지침.',
        },
      },
      createdAt: now - 4000000,
      lastUsedAt: now - 2400000,
    },
    {
      id: 'ref-hwpx-02',
      name: '붙임2_시범사업_수요조사서_양식.hwpx',
      format: 'hwpx' as const,
      size: 345000,
      contentHash: 'hash-hwpx-sample-2',
      role: 'example' as const,
      text: '[1쪽]\n2026년도 인공지능 행정업무 시범사업 수요조사서 양식\n1. 추진 목적...',
      pages: 2,
      warnings: [],
      memo: '행정안전부 권장 표준 양식 구성 및 항목 번호 체계를 준용할 것',
      codeFacts: {
        dates: [{ text: '2026-09-22', sentence: '제출기한: 2026. 9. 22.(화) 18:00한', due: true, page: 1 }],
        amounts: [],
        laws: [],
        docNumbers: ['행정안전부-1024'],
        attachments: ['수요조사서 1부', '보안서약서 1부'],
        contacts: ['044-205-0000'],
        outline: ['1. 기관 개요', '2. 사업 추진 배경 및 필요성', '3. 세부 추진 계획', '4. 소요 예산'],
      },
      analysis: {
        version: 1,
        role: 'example' as const,
        model: 'gemma4:e2b',
        analyzedAt: now - 1800000,
        example: {
          structure: '기관 개요 -> 사업 배경 -> 세부 계획 -> 예산의 4단계 표준 구조',
          outline: ['1. 기관 개요', '2. 사업 추진 배경 및 필요성', '3. 세부 추진 계획', '4. 소요 예산'],
          numberingStyle: '1. -> 가. -> (1) -> 1)',
          tone: '공식 행정문서 개조식 어조 (~함, ~임, ~바람)',
          guidance: '항목 번호 체계와 들여쓰기 2타 규칙을 엄격히 준수',
        },
      },
      createdAt: now - 3600000,
      lastUsedAt: now - 1800000,
    },
  ];

  Object.defineProperty(db.userRefs, 'toArray', {
    value: async () => sampleUserRefs,
  });

  window.addEventListener('message', (event) => {
    if (event.data?.type === 'DRAFT_GET_BODY_TEXT' && mode.startsWith('drafter-deidentify')) {
      // 비식별화 탭 미리보기: 시험용 가상 개인정보가 든 민원 회신 기안.
      window.postMessage({
        type: 'DRAFT_BODY_TEXT_RESPONSE',
        requestId: event.data.requestId,
        title: '민원인 홍길동 고충민원 처리 결과 회신',
        text: '1. 관련: 고충민원 접수(2026. 11. 3.)\n2. 신청인 정보\n  가. 성명: 홍길동\n  나. 주민등록번호: 900101-1234568\n  다. 연락처: 010-1234-5678, gildong@example.com\n  라. 주소: 부산광역시 연제구 중앙대로 1001\n3. 위 민원에 대하여 담당 직원 김민수 주무관이 현장을 확인하였으며, 처리 결과를 홍길동 님께 통보하였음을 알려 드립니다.  끝.',
        source: 'webhwp',
      }, '*');
      return;
    }
    if (event.data?.type === 'DRAFT_GET_BODY_TEXT') {
      window.postMessage({
        type: 'DRAFT_BODY_TEXT_RESPONSE',
        requestId: event.data.requestId,
        title: '2026년도 인공지능 행정업무 시범사업 추진계획 수립의 건',
        text: '1. 추진 목적 및 배경\n  가. 인공지능 행정업무 시범사업 추진계획에 따른 지자체 행정 효율성을 제고함.\n  나. 온나라 전자문서 시스템과 연계한 마춤형 AI 사이드패널 도입을 추진코자 함.\n\n2. 주요 추진 내용\n  가. 부서별 공문서 검토 및 핵심 조치사항 도출 자동화 환경을 구축함.\n  나. 대용량 첨부파일 및 공문 본문의 스마트 일괄 수신 체계를 마련함.',
        source: '웹기안기 본문',
      }, '*');
    }
    if (event.data?.type === 'DRAFT_GET_CONTEXT') {
      window.postMessage({
        type: 'DRAFT_CONTEXT_RESPONSE',
        title: '2026년도 인공지능 행정업무 시범사업 추진계획 수립의 건',
        documentKey: 'mock_doc_2026_00123',
        needsOpenBody: false,
        hasWriteBodyBtn: true,
        relatedDocs: [
          {
            title: '2026년도 인공지능 행정업무 시범사업 추진계획 알림 (행정안전부)',
            author: '디지털정부혁신과',
            docType: '수신문서',
            hasBody: true,
            status: 'loaded',
            content: '행정안전부 디지털정부혁신과 주관 2026년도 인공지능 행정업무 시범사업 추진 계획. 각 지자체 및 공공기관은 2026년 9월 22일(화) 18:00까지 수요조사서 및 보안서약서를 제출하시기 바랍니다.',
          },
          {
            title: '2026년도 지자체 정보화예산 편성 및 집행지침 알림',
            author: '지역정보화지원과',
            docType: '참고문서',
            hasBody: true,
            status: 'unloaded',
          },
        ],
      }, '*');

      setTimeout(() => {
        if (mode === 'templates') {
          window.postMessage({
            type: 'SAIDE_SET_DRAFT_PREVIEW',
            activeTab: 'templates',
          }, '*');
        } else if (mode === 'templates-format') {
          window.postMessage({ type: 'SAIDE_SET_DRAFT_PREVIEW', activeTab: 'templates' }, '*');
          const openEditor = (tries = 0) => {
            const editBtn = document.querySelector<HTMLButtonElement>('button[aria-label="부서 업무보고 양식 서식 서식 수정"]');
            if (editBtn) editBtn.click();
            else if (tries < 40) setTimeout(() => openEditor(tries + 1), 100);
          };
          setTimeout(() => openEditor(), 200);
        } else if (mode === 'drafter-review-block') {
          window.postMessage({ type: 'SAIDE_SET_DRAFT_PREVIEW', activeTab: 'review' }, '*');
          setTimeout(() => {
            window.postMessage({ type: 'SAIDE_SET_REVIEW_PREVIEW', subTab: 'block' }, '*');
            setTimeout(() => {
              const area = document.querySelector<HTMLTextAreaElement>('textarea');
              const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
              if (area && setter) {
                setter.call(area, '온나라 전자문서 시스템과 연계해서 맞춤형 AI 사이드패널을 도입하는 것을 추진하려고 합니다.');
                area.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }, 150);
          }, 120);
        } else if (mode.startsWith('drafter-deidentify')) {
          window.postMessage({ type: 'SAIDE_SET_DRAFT_PREVIEW', activeTab: 'deidentify' }, '*');
          // 캡처에 후보 검토 단계가 보이도록 불러온 뒤 '개인정보 찾기'를 한 번 누른다.
          const clickFind = (tries = 0) => {
            const findBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
              .find((b) => b.textContent?.includes('개인정보 찾기') && !b.disabled);
            if (findBtn) {
              findBtn.click();
              if (mode === 'drafter-deidentify-result') setTimeout(() => void processAll(), 300);
            } else if (tries < 40) setTimeout(() => clickFind(tries + 1), 100);
          };
          // 결과 화면: 후보를 모두 '처리'로 정하고 3번 칸(비식별본 확인·반영)으로 내린다.
          const processAll = async () => {
            const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
            for (const b of [...document.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '처리')) {
              b.click();
              await wait(30);
            }
            await wait(300);
            [...document.querySelectorAll('*')]
              .find(e => e.children.length === 0 && e.textContent?.trim().startsWith('3. 비식별본'))
              ?.scrollIntoView({ block: 'start' });
          };
          setTimeout(() => clickFind(), 200);
        } else if (mode === 'drafter-review') {
          window.postMessage({
            type: 'SAIDE_SET_DRAFT_PREVIEW',
            activeTab: 'review',
          }, '*');
          const sampleTitleBefore = '2026년도 인공지능 행정업무 시범사업 추진계획 수립의 건';
          const sampleBodyBefore = `1. 추진 목적 및 배경
  가. 인공지능 행정업무 시범사업 추진계획에 따른 지자체 행정 효율성을 제고함.
  나. 온나라 전자문서 시스템과 연계한 마춤형 AI 사이드패널 도입을 추진코자 함.

2. 주요 추진 내용
  가. 부서별 공문서 검토 및 핵심 조치사항 도출 자동화 환경을 구축함.
  나. 대용량 첨부파일 및 공문 본문의 스마트 일괄 수신 체계를 마련함.

3. 세부 일정 및 조치계획
  가. 시범사업 수요조사서 및 보안서약서 제출: 2026. 9. 22.(화)한
  나. 부서 의견 수렴 및 시스템 연계 테스트: 2026. 10. 15.까지

4. 행정 사항
  가. 본 사업 추진을 위한 정보화 예산 집행 협의 완료.
  나. 관련 서식: 붙임 시범사업 수요조사서 1부.  끝.`;
          const sampleTitleAfter = '2026년도 인공지능 행정업무 시범사업 추진계획 수립의 건';
          const sampleBodyAfter = `1. 추진 목적 및 배경
  가. 인공지능 행정업무 시범사업 추진계획에 따른 지자체 행정 효율성을 제고함.
  나. 온나라 전자문서 시스템과 연계한 맞춤형 AI 사이드패널 도입을 추진하고자 함.

2. 주요 추진 내용
  가. 부서별 공문서 검토 및 핵심 조치사항 도출 자동화 환경을 구축함.
  나. 대용량 첨부파일 및 공문 본문의 스마트 일괄 수신 체계를 마련함.

3. 세부 일정 및 조치계획
  가. 시범사업 수요조사서 및 보안서약서 제출: 2026. 9. 22.(화)한
  나. 부서 의견 수렴 및 시스템 연계 테스트: 2026. 10. 15.까지

4. 행정 사항
  가. 본 사업 추진을 위한 정보화 예산 집행 협의 완료.
  나. 관련 서식: 붙임 시범사업 수요조사서 1부.  끝.`;

          setTimeout(() => {
            window.postMessage({
              type: 'SAIDE_SET_REVIEW_PREVIEW',
              titleText: sampleTitleBefore,
              bodyText: sampleBodyBefore,
              spellCheckedTitle: sampleTitleAfter,
              spellCheckedText: sampleBodyAfter,
              subTab: 'spellcheck',
              spellViewMode: 'diff',
            }, '*');
          }, 120);
        } else if (mode === 'drafter-refs') {
          window.postMessage({
            type: 'SAIDE_SET_DRAFT_PREVIEW',
            templateId: 'builtin-work-report',
            prompt: '수신 공문 지침 및 참고자료에 따라 2026년도 인공지능 행정업무 시범사업 추진계획 업무보고 초안을 작성해줘.',
          }, '*');
          setTimeout(() => {
            const checkboxes = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
            checkboxes.forEach((cb) => {
              if (!cb.checked) cb.click();
            });
            setTimeout(() => {
              const expandBtns = [...document.querySelectorAll<HTMLButtonElement>('button')];
              const analyzeBtn = expandBtns.find((b) => b.textContent?.trim() === '분석');
              analyzeBtn?.click();
            }, 100);
          }, 180);
        } else if (new URLSearchParams(location.search).get('state') === 'init') {
          window.postMessage({
            type: 'SAIDE_SET_DRAFT_PREVIEW',
            templateId: 'builtin-work-report',
            prompt: '수신 공문 지침에 따라 2026년도 인공지능 행정업무 시범사업 추진계획 업무보고 초안을 작성해줘.',
          }, '*');
        } else if (new URLSearchParams(location.search).get('state') === 'ref-expanded') {
          window.postMessage({
            type: 'SAIDE_SET_DRAFT_PREVIEW',
            templateId: 'builtin-work-report',
            prompt: '수신 공문 지침에 따라 2026년도 인공지능 행정업무 시범사업 추진계획 업무보고 초안을 작성해줘.',
          }, '*');
          setTimeout(() => {
            const btns = [...document.querySelectorAll('button')];
            const contentBtn = btns.find((b) => b.textContent?.includes('내용'));
            contentBtn?.click();
          }, 180);
        } else {
          window.postMessage({
            type: 'SAIDE_SET_DRAFT_PREVIEW',
            templateId: 'builtin-work-report',
            recommendedTitle: '2026년도 인공지능 행정업무 시범사업 추진계획 수립의 건',
            prompt: '수신 공문 지침에 따라 2026년도 인공지능 행정업무 시범사업 추진계획 업무보고 초안을 작성해줘.',
            draft: `1. 추진 목적
  가. 인공지능 행정업무 시범사업 추진계획에 따른 지자체 행정 효율성 제고
  나. 온나라 전자문서 시스템과 연계한 맞춤형 AI 사이드패널 도입 추진

2. 주요 추진 내용
  가. 부서별 공문서 검토 및 핵심 조치사항 도출 자동화 환경 구축
  나. 대용량 첨부파일 및 공문 본문의 스마트 일괄 수신 체계 마련
  다. 안전한 로컬 LLM 기반 정보보안 가이드라인 준수

3. 세부 일정 및 조치계획
  가. 시범사업 수요조사서 및 보안서약서 제출: 2026. 9. 22.(화)한
  나. 부서 의견 수렴 및 시스템 연계 테스트: 2026. 10. 15.까지

4. 행정 사항
  가. 본 사업 추진을 위한 정보화 예산 집행 협의 완료
  나. 관련 서식: 붙임 시범사업 수요조사서 1부.  끝.`,
          }, '*');
        }
      }, 80);
    }
  });

  if (mode === 'onnara-drafter-sidecar') {
    const { OnnaraMockFrame } = await import('./OnnaraMockFrame');
    createRoot(document.getElementById('root')!).render(
      <OnnaraMockFrame variant="drafter">
        <DrawerApp />
      </OnnaraMockFrame>
    );
  } else {
    createRoot(document.getElementById('root')!).render(<DrawerApp />);
  }

} else {
  await import('@/entrypoints/sidepanel/style.css');

  const sampleScheduleTasks = [
    {
      id: 1,
      title: '시범사업 수요조사서 및 보안서약서 제출',
      status: 'todo' as const,
      dueDate: '2026-09-22',
      due: { date: '2026-09-22', time: '18:00', text: '2026-09-22(화) 18:00까지', yearInferred: false },
      evidence: '제출 서식: 붙임 2. 시범사업 수요조사서 및 보안서약서 각 1부 (2026-09-22까지)',
      evidenceVerified: true,
      deliverables: ['시범사업 수요조사서 1부', '보안서약서 1부'],
      contact: '행정안전부 디지털정부혁신과 (044-205-0000)',
      source: {
        docTitle: '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
        docUrl: sampleTab.url,
        conversationId: 1,
      },
      dedupeKey: '2026년도 인공지능 행정업무 시범사업 추진계획 알림::시범사업 수요조사서 및 보안서약서 제출',
      createdAt: now - 86400000,
      updatedAt: now - 86400000,
    },
    {
      id: 2,
      title: '온나라 AI 연계 지침 개정안 부서 검토의견 제출',
      status: 'todo' as const,
      dueDate: '2026-09-18',
      due: { date: '2026-09-18', time: '18:00', text: '2026-09-18 18:00한', yearInferred: false },
      evidence: '온나라 AI 연계 지침 검토의견 제출 (2026-09-18한)',
      evidenceVerified: true,
      contact: '행정안전부 정보화기반과',
      source: {
        docTitle: '온나라 연계 AI 어시스턴트 보안관리지침(안) 알림',
        conversationId: 2,
      },
      dedupeKey: '온나라 연계 AI 어시스턴트 보안관리지침(안) 알림::온나라 AI 연계 지침 개정안 부서 검토의견 제출',
      createdAt: now - 86400000 * 2,
      updatedAt: now - 86400000,
    },
    {
      id: 3,
      title: '지자체 정보화예산 집행현황 3분기 제출',
      status: 'todo' as const,
      dueDate: '2026-09-25',
      due: { date: '2026-09-25', time: '17:00', text: '2026-09-25 17:00한', yearInferred: false },
      evidence: '각 지자체는 3분기 정보화예산 집행내역을 2026년 9월 25일까지 온나라 시스템으로 회신 바랍니다.',
      evidenceVerified: true,
      deliverables: ['3분기 정보화예산 집행현황 서식'],
      contact: '행정안전부 지역정보화지원과 (044-205-1111)',
      source: {
        docTitle: '2026년도 지자체 정보화예산 편성 및 집행지침 알림',
        conversationId: 3,
      },
      dedupeKey: '2026년도 지자체 정보화예산 편성 및 집행지침 알림::지자체 정보화예산 집행현황 3분기 제출',
      createdAt: now - 43200000,
      updatedAt: now - 43200000,
    },
    {
      id: 4,
      title: '공공부문 클라우드 네이티브 전환 2차 수요 피드백 회신',
      status: 'todo' as const,
      dueDate: '2026-09-15',
      due: { date: '2026-09-15', text: '2026-09-15까지', yearInferred: false },
      evidence: '수요조사 2차 피드백 9월 15일까지 제출 요망',
      evidenceVerified: true,
      source: {
        docTitle: '공공부문 클라우드 네이티브 전환 2차 안내',
        conversationId: 4,
      },
      dedupeKey: '공공부문 클라우드 네이티브 전환 2차 안내::공공부문 클라우드 네이티브 전환 2차 수요 피드백 회신',
      createdAt: now - 86400000 * 6,
      updatedAt: now - 86400000 * 3,
    },
    {
      id: 5,
      title: '인공지능 윤리 가이드라인 부서 의견 수렴',
      status: 'todo' as const,
      dueDate: '',
      evidence: '가이드라인 개정안에 대해 의견이 있는 부서는 수시 제출',
      evidenceVerified: false,
      source: {
        docTitle: '공공분야 AI 윤리 가이드라인 제정 의견수렴',
        conversationId: 5,
      },
      dedupeKey: '공공분야 AI 윤리 가이드라인 제정 의견수렴::인공지능 윤리 가이드라인 부서 의견 수렴',
      createdAt: now - 86400000,
      updatedAt: now - 86400000,
    },
  ];

  /** 공유/공람 브리핑(N1) 표본. 전부 목록 표에서 읽은 값이다 — 본문은 열지 않는다. */
  const day = (n: number) => new Date(now - n * 86400000).toISOString().slice(0, 10);
  const sampleInboxDocs = [
    {
      key: 'inbox-1', group: 'g1',
      title: '2026년도 인공지능 행정업무 시범사업 수요조사 제출(9. 22.까지)',
      reportDate: day(1), sender: '행정안전부 디지털정부혁신과', department: '기획예산담당관',
      hasAttachment: true, readState: 'unread' as const,
      category: 'deadline' as const, reason: '제목에서 기한 “9. 22.”을 찾았습니다',
      due: { date: '2026-09-22', text: '9. 22.까지', yearInferred: true },
      dueDate: '2026-09-22', classifier: 'rule' as const,
      firstSeenAt: now - 3600000, lastSeenAt: now - 3600000, briefedAt: now - 3600000,
    },
    {
      key: 'inbox-2', group: 'g2',
      title: '지자체 정보화예산 3분기 집행현황 회신 요청',
      reportDate: day(1), sender: '행정안전부 지역정보화지원과', department: '정보통신과',
      hasAttachment: true, readState: 'unread' as const,
      category: 'deadline' as const, reason: '제목에서 기한 “9. 25.”을 찾았습니다',
      due: { date: '2026-09-25', text: '9. 25.한', yearInferred: true },
      dueDate: '2026-09-25', classifier: 'rule' as const,
      firstSeenAt: now - 7200000, lastSeenAt: now - 7200000, briefedAt: now - 7200000,
    },
    {
      key: 'inbox-3', group: 'g3',
      title: '온나라 연계 AI 어시스턴트 보안관리지침(안) 부서 의견조회',
      reportDate: day(2), sender: '행정안전부 정보화기반과', department: '정보통신과',
      hasAttachment: true, readState: 'unread' as const,
      category: 'mine' as const, reason: '유사 피드백 “정보화예산 집행현황” 참고 · 관심 키워드 “정보화”가 걸린 문서',
      dueDate: '', classifier: 'personalized' as const,
      firstSeenAt: now - 86400000, lastSeenAt: now - 86400000, briefedAt: now - 86400000,
    },
    {
      key: 'inbox-4', group: 'g4',
      title: '공공데이터 개방 품질진단 지원사업 설명회 개최 알림',
      reportDate: day(2), sender: '디지털플랫폼정부위원회', department: '기획예산담당관',
      hasAttachment: false, readState: 'unread' as const,
      category: 'notice' as const, reason: '기한도 조치 요구도 없어 공람으로 보았습니다',
      dueDate: '', classifier: 'model' as const,
      firstSeenAt: now - 86400000 * 2, lastSeenAt: now - 86400000 * 2, briefedAt: now - 86400000 * 2,
    },
    {
      key: 'inbox-5', group: 'g5',
      title: '직장 동호회 가을 체육행사 참가 신청 안내',
      reportDate: day(3), sender: '운영지원과', department: '운영지원과',
      hasAttachment: false, readState: 'read' as const,
      category: 'filtered' as const, reason: '제외 키워드 “동호회”에 걸려 범위 밖으로 두었습니다',
      dueDate: '', classifier: 'rule' as const,
      firstSeenAt: now - 86400000 * 3, lastSeenAt: now - 86400000 * 3,
    },
  ];

  const sampleInboxRun = {
    id: 1, at: now - 3600000, trigger: 'alarm' as const,
    scanned: 12, added: 4, briefed: 4, filtered: 1, readStateChanged: 0,
  };

  if (mode === 'automation') {
    localStorage.setItem('saide.view', 'automation');
  } else if (mode === 'schedule') {
    localStorage.setItem('saide.view', 'schedule');
    localStorage.setItem('saide.scheduleMode', 'month');
  } else if (mode === 'inbox' || mode === 'onnara-inbox-sidepanel') {
    localStorage.setItem('saide.view', 'inbox');
  } else if (mode === 'knowledge') {
    localStorage.setItem('saide.view', 'knowledge');
    setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('.kn-search input');
      if (input) {
        const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        nativeInputValueSetter?.call(input, '시범사업');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const form = input.closest('form');
        form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
    }, 50);
  } else {
    localStorage.setItem('saide.view', 'ai');
  }

  const { db } = await import('@/lib/storage/db');
  Object.defineProperty(db.table('tasks'), 'toArray', {
    value: async () => sampleScheduleTasks,
  });

  /** Dexie 질의 사슬(orderBy().reverse().limit().toArray())을 그대로 흉내 낸다. */
  const rowsOf = <T,>(rows: T[]) => {
    const chain = { reverse: () => chain, limit: () => chain, toArray: async () => rows };
    return () => chain;
  };
  Object.defineProperty(db.inboxDocs, 'orderBy', { value: rowsOf(sampleInboxDocs) });
  Object.defineProperty(db.inboxRuns, 'orderBy', { value: rowsOf([sampleInboxRun]) });

  const { useInbox } = await import('@/lib/inbox/panel');
  useInbox.setState({
    briefing: {
      at: sampleInboxRun.at,
      listName: '공유/공람 > 받은문서',
      trigger: 'alarm',
      scanned: 12,
      added: 4,
      filtered: 1,
      groups: (['deadline', 'mine', 'notice'] as const)
        .map(category => ({ category, docs: sampleInboxDocs.filter(doc => doc.category === category) }))
        .filter(group => group.docs.length > 0),
      readState: { unread: 11, read: 1, unknown: 0, changed: 0 },
    },
  });
  const { useSchedule } = await import('@/lib/schedule/store');
  useSchedule.setState({ tasks: sampleScheduleTasks, loaded: true });

  const { useChat } = await import('@/lib/chat/store');
  const { useAutomation } = await import('@/lib/automation/jobs');

  useAutomation.setState({
    jobs: [
      {
        id: 'job-1',
        kind: 'download-attachments',
        label: '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
        origin: 'automation',
        status: 'done',
        createdAt: now - 60000,
        finishedAt: now - 15000,
        summary: '첨부파일 3건 다운로드 완료',
        files: [
          {
            name: '붙임1_2026_AI행정업무_추진계획.hwp',
            path: 'C:\\Downloads\\붙임1_2026_AI행정업무_추진계획.hwp',
            status: 'complete',
            downloadId: 101,
          },
          {
            name: '붙임2_시범사업_수요조사서_양식.hwpx',
            path: 'C:\\Downloads\\붙임2_시범사업_수요조사서_양식.hwpx',
            status: 'complete',
            downloadId: 102,
          },
          {
            name: '붙임3_보안서약서.pdf',
            path: 'C:\\Downloads\\붙임3_보안서약서.pdf',
            status: 'complete',
            downloadId: 103,
          },
        ],
      },
    ],
  });

  const messages = [
    {
      id: 1,
      conversationId: 1,
      role: 'user' as const,
      content: '/요약 2026년도 인공지능 행정업무 시범사업 추진계획 알림 공문의 핵심 내용과 우리 과 조치사항을 요약해줘.',
      createdAt: now,
    },
    {
      id: 2,
      conversationId: 1,
      role: 'assistant' as const,
      content: `### 📋 [공문 요약] 2026년도 인공지능 행정업무 시범사업 추진계획 알림

**1. 추진 목적 및 배경**
* 행정안전부 디지털정부혁신과 주관 온나라 연계 AI 어시스턴트 도입
* 실무 부서의 공문서 신속 검토, 조치사항 도출 및 대용량 첨부 순차 다운로드 지원

**2. 핵심 조치사항 (우리 과 할 일)**
* **제출 기한**: \`2026-09-22(화) 18:00까지\` *(원문 확인)*
* **제출 서식**: 붙임 2. 시범사업 수요조사서 및 보안서약서 각 1부
* **제출 방법**: 온나라 전자문서 회신 (수신: 디지털정부혁신과)

**3. 문의 및 담당 부서**
* 행정안전부 디지털정부혁신과 (044-205-0000)`,
      taskCandidates: [
        {
          title: '시범사업 수요조사서 및 보안서약서 제출',
          due: { date: '2026-09-22', time: '18:00', text: '2026-09-22(화) 18:00까지', yearInferred: false },
          evidence: '제출 서식: 붙임 2. 시범사업 수요조사서 및 보안서약서 각 1부 (2026-09-22까지)',
          evidenceVerified: true,
          deliverables: ['시범사업 수요조사서 1부', '보안서약서 1부'],
          contact: '행정안전부 디지털정부혁신과 (044-205-0000)',
        },
      ],
      sourceDoc: {
        title: '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
        url: sampleTab.url,
      },
      createdAt: now + 1,
    },
  ];

  if (mode === 'knowledge-chat') {
    localStorage.setItem('saide.knowledgeMode', '1');
    messages.push(
      { id: 3, conversationId: 1, role: 'user' as const, content: '작년에는 이 시범사업에서 무엇 때문에 반려됐어?', createdAt: now + 2 } as never,
      {
        id: 4, conversationId: 1, role: 'assistant' as const, createdAt: now + 3,
        content: '작년(2025년) 시범사업에서는 **보안서약서 누락**이 가장 흔한 반려 사유였고, 수요조사 회신을 빠뜨려 1개 부서가 재접수했습니다 [2]. 올해도 보안서약서를 함께 제출해야 하므로 [1], 회신 전에 붙임 목록을 확인하세요.',
        sources: tongdalHits.slice(0, 2).map((hit, index) => ({
          n: index + 1, documentId: hit.sourceDocumentId, title: hit.title, relativePath: hit.relativePath,
          sectionPath: hit.sectionPath, pageStart: hit.pageStart, pageEnd: hit.pageEnd,
          // [1]은 현행(v2, 표본 상세의 해시 'abc'), [2]는 답변 뒤 개정된 v1 — "판본 대조"에서 둘이 갈린다.
          versionId: `sv_${index + 1}`, versionLabel: index === 0 ? 'v2' : 'v1',
          contentHash: index === 0 ? 'abc' : '5e1f0c2d9a7b4e3f8c6d1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d',
          excerptHash: '9f2c4e1a7b3d5f6e8a0c2b4d6f8e1a3c5b7d9f0e2a4c6b8d0f1e3a5c7b9d0f2e',
        })),
      } as never,
    );
  }
  if (mode === 'workplan-chat') {
    const { buildWorkPlanHandoff, renderWorkPlan } = await import('@/lib/ai/work-plan');
    const { buildTaskCandidates } = await import('@/lib/schedule/candidates');
    const title = '2026년도 스마트 행정 혁신사업 수요조사 회신 요청';
    messages.splice(0, messages.length,
      { id: 1, conversationId: 1, role: 'user' as const, content: '/업무계획', createdAt: now } as never,
      {
        id: 2, conversationId: 1, role: 'assistant' as const, createdAt: now + 1,
        content: renderWorkPlan(title, workPlanSample, workPlanSource, { reportDate: '2026-09-29' }),
        taskCandidates: buildTaskCandidates(workPlanSample, workPlanSource, new Date(2026, 8, 29)),
        sourceDoc: { title, url: sampleTab.url },
        workPlan: buildWorkPlanHandoff(title, workPlanSample, workPlanSource, sampleTab.url),
      } as never,
    );
  }
  if (mode === 'search-chat') {
    // `/검색` 결과 카드. 인명·문서번호는 문서용 표본이다.
    const searchRows = [
      ['14347', '2026.12.03', '인공지능 행정업무 시범사업 수요조사 회신', '부산광역시 디지털정책과', '접수', true],
      ['14345', '2026.12.03', '2026년도 정보화예산 편성 및 집행지침 알림', '행정안전부 지역정보화지원과', '접수', true],
      ['14312', '2026.12.01', '인공지능 행정업무 시범사업 추진계획 알림', '행정안전부 디지털정부혁신과', '접수', true],
      ['14288', '2026.11.28', '시범사업 보안서약서 제출 안내', '부산광역시 정보보안과', '접수', false],
      ['14251', '2026.11.25', '인공지능 시범사업 설명회 개최 알림', '한국지능정보사회진흥원', '접수', true],
      ['14203', '2026.11.20', '인공지능 행정업무 시범사업 참여기관 모집', '행정안전부 디지털정부혁신과', '접수', false],
    ] as const;
    messages.splice(0, messages.length,
      { id: 1, conversationId: 1, role: 'user' as const, content: '/검색 인공지능 시범사업 최근 1개월', createdAt: now } as never,
      {
        id: 2, conversationId: 1, role: 'assistant' as const, createdAt: now + 1, content: '',
        searchResult: {
          query: '인공지능 시범사업 최근 1개월',
          criteria: { title: '인공지능 시범사업' },
          appliedLabels: ['제목: 인공지능 시범사업', '보고일자: 2026.11.13 ~ 2026.12.13'],
          listName: '문서등록대장(디지털정책과)',
          totalCount: searchRows.length,
          truncated: false,
          originUrl: sampleTab.url,
          searchedAt: now,
          pageLocations: { 1: { url: sampleTab.url, framePath: [0] } },
          rows: searchRows.map(([no, date, title, sender, status, att]) => ({
            id: `DOC-${no}`, rowNumber: no, reportDate: date, title, sender, status,
            reporter: '홍길동', hasAttachment: att, pageNumber: 1,
          })),
        },
      } as never,
    );
  }
  if (mode === 'onboarding') data['saide.onboardingSeen'] = 0;
  if (mode === 'conversations') {
    const sampleConversations = [
      '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
      '문서등록대장 — 인공지능 시범사업 검색',
      '2026년도 지자체 정보화예산 편성 및 집행지침 알림',
      '공공데이터 개방 및 품질진단 지원사업 수요조사 안내',
      '시범사업 보안서약서 제출 안내',
    ].map((title, i) => ({
      id: i + 1, tabId: -1, title, originUrl: sampleTab.url,
      createdAt: now - i * 86400000 - 3600000, updatedAt: now - i * 86400000,
    }));
    Object.defineProperty(db.conversations, 'orderBy', { value: rowsOf(sampleConversations) });
  }
  useChat.setState({ openForTab: async () => { useChat.setState({ messages }); } });
  const { default: App } = await import('@/entrypoints/sidepanel/App');

  if (mode === 'onnara-main-sidepanel') {
    const { OnnaraMockFrame } = await import('./OnnaraMockFrame');
    createRoot(document.getElementById('root')!).render(
      <OnnaraMockFrame variant="list">
        <App />
      </OnnaraMockFrame>
    );
  } else if (mode === 'onnara-inbox-sidepanel') {
    const { OnnaraMockFrame } = await import('./OnnaraMockFrame');
    createRoot(document.getElementById('root')!).render(
      <OnnaraMockFrame variant="inbox">
        <App />
      </OnnaraMockFrame>
    );
  } else {
    createRoot(document.getElementById('root')!).render(<App />);
  }

  setTimeout(() => {
    const isMainDoc = mode === 'onnara-main-sidepanel';
    useChat.setState({
      page: {
        ...sampleTab,
        title: isMainDoc ? '온나라 2.0 접수대기함 (2건 선택됨)' : '2026년도 인공지능 행정업무 시범사업 추진계획 알림',
        text: '행정안전부 디지털정부혁신과 공문 본문 텍스트 예시입니다.',
        charCount: 3450,
        truncated: false,
        keptRatio: 1,
        estimatedTokens: 1720,
        method: 'onnara-document-list',
        extractedAt: now,
      },
    });

    if (mode === 'schedule-intent') {
      useChat.setState({
        pendingSchedule: {
          typed: '@일정 다음 주 화요일 오후 3시 시범사업 설명회 참석',
          plan: {
            kind: 'create',
            duplicate: null,
            task: {
              title: '시범사업 설명회 참석',
              status: 'todo',
              dueDate: '2026-12-22',
              due: { date: '2026-12-22', time: '15:00', text: '다음 주 화요일 오후 3시', yearInferred: true },
              notes: '말로 등록한 일정',
            },
          },
        } as never,
      });
    } else if (mode === 'analysis-confirm') {
      // `/요약`을 치고 Enter — 분석 전 확인 카드(첨부문서분석포함)가 뜬다.
      const area = document.querySelector<HTMLTextAreaElement>('textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (area && setter) {
        area.focus();
        setter.call(area, '/요약');
        area.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(() => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), 150);
      }
    } else if (mode === 'conversations') {
      document.querySelector<HTMLButtonElement>('button[aria-label="대화 목록"]')?.click();
    } else if (mode === 'slash-menu') {
      const area = document.querySelector<HTMLTextAreaElement>('textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (area && setter) {
        area.focus();
        setter.call(area, '/');
        area.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    if (mode === 'approval') {
      useChat.setState({
        pendingApproval: {
          request: {
            action: { kind: 'click', selector: 'table.doc-list tr:first-child a.doc-title' },
            humanDescription: '온나라 접수대기함에서 "2026년도 인공지능 행정업무 시범사업 추진계획 알림" 문서를 임시 백그라운드 탭으로 열어 상세 본문을 확인합니다.',
            targetLabel: '<a> "2026년도 인공지능 행정업무 시범사업 추진계획 알림"',
            pageUrl: sampleTab.url,
            pageTitle: sampleTab.title,
          },
          resolve() {},
        },
      });
    }
  }, 1600);
}
