import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

// 글꼴을 넣지 않은 한글 PDF를 읽는 데 필요한 CMap만 배포한다(전체는 170개가 넘는다). lib/extract/pdf-text.ts 참조.
const CMAP_DIR = resolve('node_modules/pdfjs-dist/cmaps');
const KOREAN_CMAP = /^(Adobe-Korea1-|KSC|UniKS-)/;

// 확장 ID 고정용 공개키(manifest.key). 언팩 확장의 ID는 폴더 경로에서 정해져, 폴더를 옮기거나 다른 PC·폴더에 풀면
// 저장소(IndexedDB·chrome.storage)가 통째로 분리된다. 공개키를 넣으면 ID가 이 키에서만 정해져 경로와 무관해진다.
// 이 값은 공개키라 저장소에 둬도 안전하다(개인키는 보관하지 않았다). 결과 ID: popnobbmpmholgejlcflnkmicegjmjah
// 웹 스토어에 올릴 빌드는 스토어가 키를 발급하므로 SAIDE_OMIT_EXTENSION_KEY=1 로 빌드해 이 필드를 뺀다.
const EXTENSION_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtTnqjJWvcK4g08Y9r2u7vXKvDDn03w6By5NwbXxNpiWkmmC4On8M0FlJpPjuzrVXD3IGFNTFgzPsVTBFA34acEhBbWUFsJifCZpuuaVRPTXy/j7vwYoo/KsS94C7V7gOl7fSy+ginvjeSD5b5nUz5ZUgvaifxa1kS/yvWoWP0Do4XxV+pbN3D3Wz9f5cGWHOiWgFSGku5MG9lMHLzUqLdcnCCTCMkEWj5ESWPoMYVgurbXudAdquVmgG7mZHDpLOPzBKsb1TBUt7/0oQZZ4XqkmomAwCTscAC5+U/vekeQTQMz+/SbS4zwev8tLr+x7SZtpG3tRcuSYY2rjcqkFDTQIDAQAB';

// manifest 전체는 이 파일에서 단일 관리한다.
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],

  vite: () => ({
    plugins: [tailwindcss()],
  }),

  hooks: {
    'build:publicAssets': (_wxt, files) => {
      for (const name of readdirSync(CMAP_DIR).filter(file => KOREAN_CMAP.test(file))) {
        files.push({ absoluteSrc: resolve(CMAP_DIR, name), relativeDest: `cmaps/${name}` });
      }
    },
    // 번들러가 Dexie 등의 비문자 코드포인트(U+FFFF 등)를 JS에 직접 넣으면
    // Chromium의 콘텐츠 스크립트 UTF-8 검사에서 거부된다. JS 이스케이프로 보존한다.
    'build:done': (wxt, output) => {
      for (const step of output.steps) {
        for (const chunk of step.chunks) {
          if (!/\.m?js$/.test(chunk.fileName)) continue;
          const fullPath = resolve(wxt.config.outDir, chunk.fileName);
          if (!existsSync(fullPath)) continue;
          let source = '';
          for (let attempt = 0; attempt < 5; attempt++) {
            try {
              source = readFileSync(fullPath, 'utf8');
              break;
            } catch (err: any) {
              if ((err.code === 'EBUSY' || err.code === 'EPERM') && attempt < 4) {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
                continue;
              }
              throw err;
            }
          }
          const escaped = source.replace(
            /[\uFDD0-\uFDEF\uFFFE\uFFFF]|[\uD800-\uDBFF][\uDFFE\uDFFF]/g,
            character => Array.from({ length: character.length }, (_, i) =>
              `\\u${character.charCodeAt(i).toString(16).padStart(4, '0')}`
            ).join('')
          );
          if (escaped !== source) {
            for (let attempt = 0; attempt < 5; attempt++) {
              try {
                writeFileSync(fullPath, escaped, 'utf8');
                break;
              } catch (err: any) {
                if ((err.code === 'EBUSY' || err.code === 'EPERM') && attempt < 4) {
                  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
                  continue;
                }
                throw err;
              }
            }
          }
        }
      }
    },
  },

  manifest: {
    ...(process.env.SAIDE_OMIT_EXTENSION_KEY ? {} : { key: EXTENSION_PUBLIC_KEY }),
    storage: { managed_schema: 'managed-policy.json' },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'none'; img-src 'self' data: blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self';",
    },
    minimum_chrome_version: '116',
    // ★ __MSG_*__ 는 public/_locales/{ko,en}/messages.json 에서 온다.
    //   이 필드들은 크롬이 스토어·확장 관리 화면에 직접 그리므로 우리 i18n
    //   모듈이 아니라 chrome.i18n 규약을 따라야 한다.
    name: '__MSG_extName__',
    short_name: '온나라 sAIde',
    default_locale: 'ko',
    description: '__MSG_extDescription__',
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },

    action: {
      default_title: '__MSG_actionTitle__',
    },

    permissions: [
      'sidePanel',
      'activeTab',
      'scripting',
      'storage',
      'contextMenus',
      'tabs',
      'webNavigation',
      'downloads',
      // 답변의 다운로드 파일 경로를 눌러 기본 프로그램으로 여는 데 필요하다.
      'downloads.open',
      // 문서 본문이 PDF 뷰어로 표시될 때 pdf.js로 글자를 뽑는 숨은 문서를 만든다.
      'offscreen',
      /**
       * 일정 탭(S07)의 기한 알림. 둘은 한 쌍이다.
       *
       * ★ 사이드패널 타이머로는 안 된다. 패널을 닫으면 문서가 사라져 타이머도 죽는다.
       *   서비스 워커를 알람이 깨워 확인하고, 알림으로 알린다. 알림은 하루 한 번이다.
       */
      'alarms',
      'notifications',
      /**
       * 사용자 데이터를 브라우저 할당량에서 빼낸다.
       *
       * ★ 이 권한이 없으면 확장의 IndexedDB는 브라우저 공용 할당량에 묶인
       *   "best-effort" 저장소다. 디스크가 부족해지면 축출 대상이 되고, 그때
       *   사라지는 것은 캐시가 아니라 사용자가 쌓아 온 일정·대화·브리핑 원장이다.
       *   이 확장은 그것들을 몇 달 단위로 보관하는 것을 전제로 만들어졌다.
       *
       * ★ 설치 화면에 추가 경고 문구를 띄우지 않는다. 얻는 것에 비해 치르는 값이 없다.
       *
       * ★ 이것으로도 막지 못하는 소실이 있다 — 확장을 **제거**하거나 다른 폴더에서
       *   다시 로드하면 브라우저가 저장소를 통째로 버린다. 그쪽은 코드로 막을 수 없어
       *   백업·복원(lib/storage/backup.ts)으로 되돌린다.
       */
      'unlimitedStorage',
    ],

    // 온나라 서버 주소는 기관마다 다르므로(도메인·내부 IP) 특정 주소를 적지 않는다.
    // 온나라 화면은 주소가 아니라 경로(/bms/…do)와 화면 구조(표 머리글·버튼)로 알아보고, 요청은 그 화면의
    // location.origin으로 보낸다(lib/onnara/draft-route.ts). 그래서 모든 사이트 권한 하나로 어느 기관에서도 동작한다.
    // 특정 IP를 다시 적지 않도록 scripts/verify-build.mjs가 매니페스트의 IP 주소 리터럴을 검사한다.
    host_permissions: [
      '<all_urls>',
      'http://localhost:11434/*',
      'http://127.0.0.1:11434/*',
      'http://localhost:10100/*',
      'http://127.0.0.1:10100/*',
      'http://*/*',
      'https://*/*',
    ],

    content_scripts: [
      {
        matches: ['<all_urls>', 'http://*/*', 'https://*/*'],
        js: ['drawer.js'],
        run_at: 'document_start',
        all_frames: true,
        match_about_blank: true,
      },
    ],

    commands: {
      _execute_action: {
        suggested_key: { default: 'Alt+Shift+A' },
        description: '__MSG_commandOpen__',
      },
      /**
       * 입력창으로 바로 가기.
       *
       * ★ 패널을 여는 단축키와 나눠 둔다. 이 단축키는 **묻고 싶은 것이 떠올랐을 때**
       *   누르는 것이라, 패널이 닫혀 있으면 열고 AI 탭으로 옮긴 뒤 커서까지 넣어 준다.
       *   브라우저가 이미 쓰는 조합이면 지정되지 않은 채로 설치되므로,
       *   사용자가 edge://extensions/shortcuts 에서 직접 정할 수 있게 둔다.
       */
      'focus-input': {
        suggested_key: { default: 'Ctrl+Shift+Q' },
        description: '__MSG_commandFocusInput__',
      },
    },

    web_accessible_resources: [
      {
        resources: ['drawer-page.html', 'sidepanel.html', 'assets/*', 'icon/*', 'cmaps/*'],
        matches: ['<all_urls>'],
      },
    ],
  },
});
