# Weekender

https://github.com/user-attachments/assets/e00f2981-0f00-4bac-a0ad-64465fa681f0

**쉬는 시간에도, AI는 맡겨 둔 개발 업무를 진행합니다.**

짧게 적어 둔 개발 업무를 AI로 구체화하고, 사람이 확정한 작업을 별도 Git worktree에서 실행하는 로컬 앱입니다. 웹과 Windows 데스크톱에서 사용할 수 있습니다.

## 빠른 시작

**필요한 도구** · Git, Node.js 22.12 이상. 웹 서버만 실행하는 경우 Node.js 20 이상이면 됩니다. AI 보강 및 실행에는 로그인한 Claude Code 또는 Codex CLI가 필요합니다.

```powershell
git clone https://github.com/jodheeee/weekender.git
cd weekender
npm ci
npm run app
```

Windows 데스크톱 앱은 로그인을 요구하지 않습니다. 창을 닫아도 트레이에서 계속 실행되며, 트레이 메뉴의 **종료**로 완전히 끌 수 있습니다. Windows 설치 파일은 Windows에서 `npm run dist`로 빌드하면 `dist/app/`에 생성됩니다.

### 브라우저에서 실행

```powershell
Copy-Item config/employees.example.txt config/employees.txt
npm start
```

`config/employees.txt`에 자신의 이메일을 적은 뒤 [http://127.0.0.1:4870](http://127.0.0.1:4870)에서 가입합니다. 웹 서버는 Node.js 기본 모듈만 사용하므로 웹 모드만 쓰는 경우 `npm ci`를 생략할 수 있습니다.

## 사용 흐름

1. **업무 등록** · 업무 메모와 작업할 로컬 Git 저장소를 등록합니다. AI 연동 화면에서 CLI 연결을 확인합니다.
2. **보강** · AI가 메모를 완료 조건으로 풀어 쓰고, 기존 코드, 정책, 영향 범위, 보안을 점검합니다. 결정이 필요한 항목은 질문으로 남깁니다.
3. **금요 브리핑** · 제안된 업무와 질문을 확인하고 실제로 맡길 작업을 선택해 확정합니다.
4. **주말 실행** · 확정된 작업을 별도 Git worktree에서 진행합니다. 리뷰 모델을 설정하면 변경 사항을 검토합니다.
5. **결과 확인** · 보고서에서 변경 사항, 검증 결과, 확인이 필요한 항목을 볼 수 있습니다. 생성된 변경은 검토 후 직접 반영합니다.

기본 일정은 실행하는 PC의 현지 시간 기준으로 매일 **01:00** 보강, 금요일 **15:00** 브리핑, 토요일 **09:00** 실행입니다. 보고서는 실행이 끝나면 저장됩니다.

## 설정

필요하면 `config/local.env.example`을 `config/local.env`로 복사해 값을 지정합니다. 설치된 앱에 별도 설정을 적용하려면 파일의 전체 경로를 `WEEKENDER_ENV` 환경 변수로 지정합니다.

| 환경 변수 | 용도 |
| --- | --- |
| `WEEKENDER_ENRICH_HOUR` / `WEEKENDER_BRIEFING_HOUR` / `WEEKENDER_RUN_HOUR` | 자동 실행 시각. 각각 0–23 또는 `off` |
| `WEEKENDER_EMPLOYEES` | 웹 모드의 가입 허용 목록 경로 |
| `WEEKENDER_DATA` | 업무, 설정, 실행 결과를 저장할 경로. 웹 모드 기본값은 `data/`, Electron은 사용자 데이터 폴더 아래 `data/` |
| `WEEKENDER_RELAY_URL` | 선택 사항인 알림 중계기 주소 |
| `WEEKENDER_AUTO_SLEEP` | 설치된 Windows 앱의 자동 절전을 끄려면 `off` |

알림 중계기를 쓸 경우 `config/env.example`을 복사해 SMTP 정보와 허용 수신 도메인을 채우고, 해당 파일을 `WEEKENDER_ENV`로 지정한 상태에서 `node relay/server.js`를 실행합니다. 중계기는 기본적으로 로컬에서만 연결을 받습니다. 예약 발송과 절전 동작은 [별도 문서](docs/AUTO_SLEEP.md)에 설명되어 있습니다.

## 프로젝트 구조

| 경로 | 역할 |
| --- | --- |
| `server/` | 업무 저장, AI 연동, 브리핑, 실행 및 보고서 |
| `web/` | 브라우저 화면 및 예시 보고서 |
| `desktop/` | Electron 데스크톱 앱 |
| `relay/` | 선택 사항인 알림 중계기 |
| `config/` | 로컬 설정 및 가입 허용 목록 예시 |

`npm test`로 문장 정리, 메일 예약, 예약 큐를 점검할 수 있습니다. 이 검사는 AI 계정이나 실제 SMTP 서버 없이 실행됩니다.
