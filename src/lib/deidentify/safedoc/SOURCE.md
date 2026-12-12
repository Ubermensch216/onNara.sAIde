# safeDoc 엔진 (가져온 코드)

기안 코파일럿 `비식별화` 탭이 쓰는 개인정보 탐지·비식별 엔진입니다. 같은 개발자의 safeDoc 프로그램에서 그대로 가져왔습니다.

- 원본: `D:\Dev\safeDoc\src` (safeDoc v1.1.0, 커밋 `a342d61`)
- 가져온 파일: `detect/` 전부, `core/{deidentify,reviewState,triage,residue,presets,session}.js`, `ai/{aiDetect,chunker,prompt,ollamaClient,verify,merge}.js`
- 가져오지 않은 것: 파일 파서·결과 파일 위생(`parsers/`, `core/hwpxWriter.js` 등), 화면(`ui/`), 대응표·복원, AI 백엔드 선택(`ai/backend.js`). 기안기는 제목·본문 글자만 다루므로 필요 없습니다.

## 원본과 다른 점

| 파일 | 내용 |
| :--- | :--- |
| `platform/desktop.js` | 원본은 Tauri 데스크톱 셸 연결. 여기서는 `aiFetch`만 남긴 대체 모듈이며, 전송 함수는 `setAiTransport`로 onNara.sAIde가 정합니다(정하지 않으면 차단). |
| `detect/rules/name.js` | `detectForeignTitleNames`: 호칭(님·씨) 앞 어절 묶음의 중간 어절이 조사(를·을·의·에게 등)로 끝나면 그 앞을 잘라 냅니다. 원본은 "처리 결과를 홍길동 님께"를 성명 하나로 잡았습니다. safeDoc 자체 테스트 289건과 평가(`npm run eval`) 결과는 수정 전후가 같습니다. |
| `index.js`, `index.d.ts` | onNara.sAIde용 진입점과 형식 선언(새로 만듦). |

그 밖의 파일은 원본 그대로입니다. 원본을 갱신해 다시 가져올 때는 위 두 파일의 수정분을 다시 적용하고 `src/lib/deidentify/draft.test.ts`를 돌리십시오.
