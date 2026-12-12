// onNara.sAIde 대체 모듈 — safeDoc 원본의 src/platform/desktop.js(Tauri 데스크톱 셸 연결)를 대신한다.
//
// safeDoc의 ai/ollamaClient.js가 이 모듈에서 aiFetch만 가져다 쓴다. 원본 파일을 고치지 않도록
// 같은 경로·같은 이름으로 두고, 실제 전송은 onNara.sAIde가 정한 함수(setAiTransport)로 넘긴다.
// 전송 함수를 정하지 않으면 요청을 보내지 않고 거부한다(개인정보가 실린 요청이므로 기본값은 차단).

let transport = null;

/** onNara.sAIde가 AI 전송 함수를 정한다. null이면 차단한다. */
export function setAiTransport(fn) {
  transport = typeof fn === 'function' ? fn : null;
}

export function aiFetch(url, init) {
  if (!transport) return Promise.reject(new Error('AI 전송 경로가 설정되지 않았습니다.'));
  return transport(url, init);
}
