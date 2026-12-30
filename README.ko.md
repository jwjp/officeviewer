# Officeview

[English](README.md) | **한국어**

PDF, 한글(HWP·HWPX), Word(DOCX), OpenDocument(ODT·ODP), RTF, PowerPoint(PPTX), 전자책(EPUB) 문서를 여는 읽기 전용 오픈소스 뷰어입니다. 웹과 Windows 앱이 같은 화면을 사용합니다. 파일은 기기 안에서만 읽고 어디에도 보내지 않습니다.

[웹에서 사용하기](https://jiwon.io/officeviewer/)

## 지원 형식

| 형식 | 확장자 | 알아둘 점 |
| --- | --- | --- |
| PDF | `.pdf` | 암호 문서 지원. 양식 입력과 문서 안의 스크립트는 실행하지 않음 |
| 한글 | `.hwp` `.hwpx` | HWP 3.0, 5.0, HWPX와 암호 문서 지원. 문서의 글꼴이 기기에 없으면 비슷한 글꼴로 표시되어 줄바꿈과 쪽수가 달라질 수 있음 |
| Word | `.docx` `.docm` `.dotx` | Word가 저장한 쪽 나눔 표시를 따르고, 표시가 없으면 앱이 계산함. 쪽 위치와 쪽수가 Word와 다를 수 있음 |
| OpenDocument 문서 | `.odt` `.ott` | 쪽 나눔은 앱이 계산함 |
| RTF | `.rtf` | 쪽 나눔은 앱이 계산함 |
| PowerPoint | `.pptx` `.pptm` `.ppsx` `.potx` | 애니메이션과 전환 효과는 재생하지 않음 |
| OpenDocument 발표 자료 | `.odp` `.otp` | 애니메이션과 전환 효과, 소리와 영상은 재생하지 않음 |
| 전자책 | `.epub` | 쪽 대신 장 단위로 표시함. 책에 포함된 스크립트는 실행하지 않음 |

파일은 200MB까지 열 수 있습니다. 매크로는 실행하지 않습니다. 암호가 걸린 PDF, HWP, Word, PowerPoint, OpenDocument 문서는 암호를 입력하면 열립니다. 구형 `.doc`·`.ppt`, 복제 방지(DRM)가 걸린 전자책과 권한 관리(IRM)가 걸린 Office 문서는 지원하지 않으며, 열면 이유를 알려 줍니다. 스프레드시트는 [Sheetview](https://github.com/jwjp/sheetviewer)를 사용하세요.

제출용 문서처럼 원본과 똑같은 배치가 중요하면 해당 문서를 만든 프로그램에서 확인하세요.

## 기능

- 쪽 이동, 너비·쪽 맞춤, 10%~500% 확대
- 문서 전체에서 찾기. 대소문자와 띄어쓰기를 구분하지 않음
- 글자 선택과 복사
- 링크와 목차로 정확한 위치까지 이동하고 `Alt+←`로 되돌아오기, 지난번에 읽던 곳부터 열기
- PDF 쪽 돌려 보기
- 쪽 미리보기(PDF·한글·발표 자료)와 목차(문서에 있을 때)
- 메모와 발표자 노트를 목록으로 보고 그 위치로 이동하기
- 인쇄, PowerPoint와 ODP 전체 화면 발표
- 영어·한국어 화면(처음에는 영어), 시스템 설정을 따르는 어두운 화면
- 웹 버전: 한 번 방문하면 인터넷 없이도 열리고(HWP는 한 번 연 뒤부터), 브라우저 메뉴에서 앱처럼 설치할 수 있음
- Windows 앱: 연결 프로그램 등록, 최근 문서

단축키: `Ctrl+O` 열기, `Ctrl+F` 찾기, `F3`·`Shift+F3` 다음·이전 결과, `Ctrl+P` 인쇄, `Ctrl` `+` `-` `0` 배율, `Alt+←` 링크를 누르기 전 위치로. Windows 앱에서는 `F5`로 발표를 시작합니다.

## Windows 앱

[GitHub Releases](https://github.com/jwjp/officeviewer/releases)에서 설치 파일을 받으세요. 코드 서명이 없어 SmartScreen 경고가 나올 수 있으니, 받은 파일이 `SHA256SUMS.txt`와 일치하는지 확인할 수 있습니다. 설치해도 기존 기본 앱은 바뀌지 않습니다.

앱을 켜면 GitHub에서 새 버전을 확인합니다. 새 버전은 서명을 검증하며, **업데이트 설치**를 눌러야 설치됩니다. 이 확인 외에는 인터넷을 사용하지 않습니다.

직접 빌드하려면 Node.js와 [Tauri 준비물](https://tauri.app/start/prerequisites/)을 설치한 뒤 실행하세요.

```sh
npm ci --ignore-scripts
npm run desktop:build
```

설치 파일은 `src-tauri/target/release/bundle/nsis/`에 생깁니다. 배포 절차는 [docs/releasing.md](docs/releasing.md)(영어)에 있습니다.

## 안전하게 여는 방법

- 파일 형식은 확장자가 아니라 내용으로 판단합니다.
- 한글 문서는 별도 워커에서 읽고, 스크립트와 네트워크가 막힌 이미지로 표시합니다.
- 나머지 문서는 웹 페이지 형태로 바꿔 앱, 저장소, 네트워크에 접근할 수 없는 sandbox 프레임 안에서 표시합니다. 외부에 연결된 그림과 영상은 불러오지 않습니다.
- 링크는 웹과 이메일만 허용하고, 열기 전에 주소를 보여 줍니다.
- 읽던 곳부터 열기 위해 최근 문서 50개의 쪽 번호를 이 기기에만 저장합니다. 파일 이름과 내용 대신 지문값으로 구분하며, Windows 앱의 **목록 지우기**를 누르면 함께 지워집니다.
- Windows 앱의 화면은 사용자가 고른 파일과 최근 문서만 읽을 수 있습니다.

취약점은 공개 이슈 대신 [SECURITY.md](SECURITY.md)의 방법으로 알려 주세요.

## 개발

```sh
npm ci --ignore-scripts
npm run vendor        # npm 패키지에서 web/vendor 생성
npm run serve         # http://127.0.0.1:4174
npm run site          # dist/에 웹 버전 생성
npm test
npx playwright install chromium
npm run test:browser
```

`web/vendor`는 커밋하지 않습니다. 렌더러나 `web/frame/`을 바꾸면 `npm run vendor`를, 브라우저 테스트 전에는 `npm run site`를 다시 실행하세요. 설치된 Edge로 테스트하려면 `PLAYWRIGHT_CHANNEL=msedge`를 지정합니다. 구조는 [docs/architecture.md](docs/architecture.md)(영어)에 있습니다.

문제를 알릴 때 문서를 첨부한다면 개인정보를 먼저 지워 주세요.

## 라이선스

Officeview 코드는 [MIT](LICENSE)입니다. 렌더링은 다음 프로젝트 덕분에 가능합니다.

- [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0)
- [rhwp](https://github.com/edwardkim/rhwp) (MIT)
- [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) (Apache-2.0)
- [pptx-renderer](https://github.com/aiden0z/pptx-renderer) (Apache-2.0)
- [JSZip](https://github.com/Stuk/jszip) (MIT)

라이선스 전문은 빌드된 `web/vendor`에 포함됩니다. Officeview는 한글과컴퓨터, Microsoft, Adobe와 관련이 없습니다.
