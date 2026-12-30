import { followLanguage, pageLanguage } from "./site.js";

const texts = {
  ko: {
    open: "열기", openTitle: "문서 열기 (Ctrl+O)", pages: "쪽", pagesTitle: "쪽 미리보기", outline: "목차", notes: "메모", speakerNotes: "{page}쪽 발표자 노트",
    back: "이전 위치로 (Alt+←)", rotate: "오른쪽으로 돌리기", resumed: "지난번에 읽던 곳부터 보여 줍니다.",
    page: "현재 쪽", part: "현재 장", zoomOut: "축소", zoomIn: "확대", zoom: "배율", fitWidth: "너비 맞춤", fitPage: "쪽 맞춤",
    find: "찾기", findPrevious: "이전 결과", findNext: "다음 결과", findNone: "없음",
    edit: "한펜으로 편집", popupBlocked: "브라우저가 새 창을 막았습니다. 팝업을 허용해 주세요.",
    print: "인쇄", present: "발표", info: "문서 정보", language: "English",
    heading: "문서를 여기에 놓으세요", subheading: "파일은 이 기기에서만 읽고 어디에도 보내지 않습니다.",
    choose: "문서 선택", recent: "최근 문서", clear: "목록 지우기",
    formats: "PDF · HWP · HWPX · DOCX · ODT · RTF · PPTX · ODP · EPUB",
    loading: "문서를 여는 중", loadingHwp: "한글 문서를 여는 중. 처음에는 엔진을 불러오느라 조금 더 걸립니다.",
    printing: "인쇄 준비 중", cancel: "취소", ok: "확인", close: "닫기",
    update: "업데이트 설치", updateReady: "새 버전 {version}을 받았습니다. 설치하면 앱이 닫힙니다.", updateFailed: "업데이트를 설치하지 못했습니다.",
    passwordTitle: "암호가 걸린 문서입니다", passwordLabel: "암호", passwordWrong: "암호가 맞지 않습니다.",
    linkTitle: "이 링크를 열까요?", linkOpen: "브라우저에서 열기", linkBlocked: "웹과 이메일 링크만 열 수 있습니다.",
    errorTitle: "문서를 열 수 없습니다", details: "자세한 내용", printFailed: "인쇄를 준비하지 못했습니다.",
    pageFailed: "{page}쪽을 표시하지 못했습니다.",
    infoTitle: "제목", infoAuthor: "지은이", infoModified: "수정한 날짜", infoFormat: "형식", infoSize: "크기", infoPages: "쪽수", infoParts: "장 수",
    noteDocx: "쪽 나눔은 Word가 저장한 표시를 따르고, 표시가 없으면 앱이 계산합니다. 쪽 위치와 쪽수가 Word와 다를 수 있습니다.",
    noteOdt: "쪽 나눔은 앱이 계산하므로 쪽 위치와 쪽수가 원래 앱과 다를 수 있습니다.",
    noteRtf: "쪽 나눔은 앱이 계산하므로 쪽 위치와 쪽수가 원래 앱과 다를 수 있습니다.",
    noteEpub: "전자책은 쪽이 정해져 있지 않아 파일에 나뉜 단위(대개 장)로 표시합니다. 책에 포함된 스크립트는 실행하지 않습니다.",
    noteHwp: "문서에 쓰인 글꼴이 이 기기에 없으면 비슷한 글꼴로 표시되어 줄바꿈과 쪽수가 한글과 다를 수 있습니다.",
    notePptx: "애니메이션과 전환 효과는 재생하지 않습니다. 외부에 연결된 그림과 영상은 불러오지 않습니다.",
    noteOdp: "애니메이션과 전환 효과, 소리와 영상은 재생하지 않습니다.",
    notePdf: "양식 입력과 문서에 포함된 스크립트는 실행하지 않습니다.",
    missing: "파일을 찾을 수 없습니다. 옮겼거나 이름을 바꿨거나 지웠을 수 있습니다.",
    tooLarge: "파일이 너무 큽니다. 200MB까지 열 수 있습니다.",
    tooLargeUnpacked: "압축을 풀면 너무 커지는 파일이라 열지 않았습니다.",
    encryptedOffice: "이 문서의 보호 방식은 지원하지 않습니다(권한 관리(IRM) 또는 오래된 암호화). 원래 앱에서 보호를 해제한 뒤 열어 주세요.",
    legacyDoc: "구형 .doc 문서는 지원하지 않습니다. Word에서 .docx나 PDF로 저장한 뒤 열어 주세요.",
    legacyPpt: "구형 .ppt 문서는 지원하지 않습니다. PowerPoint에서 .pptx나 PDF로 저장한 뒤 열어 주세요.",
    protectedBook: "복제 방지(DRM)가 걸린 전자책입니다. 구입한 서점의 앱에서 열어 주세요.",
    notYet: "이 종류의 OpenDocument 파일은 아직 지원하지 않습니다. PDF로 저장한 뒤 열어 주세요.",
    spreadsheet: "스프레드시트는 Sheetview에서 열 수 있습니다.",
    damaged: "파일이 손상되었거나 끝까지 받아지지 않았습니다.",
    unknown: "지원하는 문서가 아닙니다. PDF, HWP, HWPX, DOCX, ODT, RTF, PPTX, ODP, EPUB을 열 수 있습니다.",
    failed: "문서를 읽는 중 문제가 생겼습니다. 파일이 손상되었거나 아직 지원하지 않는 내용이 있을 수 있습니다.",
  },
  en: {
    open: "Open", openTitle: "Open a document (Ctrl+O)", pages: "Pages", pagesTitle: "Pages in a side bar", outline: "Contents", notes: "Notes", speakerNotes: "Speaker notes, slide {page}",
    back: "Back to where you were (Alt+Left)", rotate: "Turn right", resumed: "Continued where you stopped last time.",
    page: "Current page", part: "Current chapter", zoomOut: "Zoom out", zoomIn: "Zoom in", zoom: "Zoom", fitWidth: "Fit width", fitPage: "Fit page",
    find: "Find", findPrevious: "Previous match", findNext: "Next match", findNone: "None",
    edit: "Edit in Hanpen", popupBlocked: "The browser blocked the new window. Please allow pop-ups.",
    print: "Print", present: "Present", info: "Document info", language: "한국어",
    heading: "Drop a document here", subheading: "Files are read on this device and never sent anywhere.",
    choose: "Choose a document", recent: "Recent documents", clear: "Clear list",
    formats: "PDF · HWP · HWPX · DOCX · ODT · RTF · PPTX · ODP · EPUB",
    loading: "Opening the document", loadingHwp: "Opening the HWP document. The first one takes longer while the engine loads.",
    printing: "Preparing to print", cancel: "Cancel", ok: "OK", close: "Close",
    update: "Install update", updateReady: "Version {version} is ready. The app closes to install it.", updateFailed: "The update could not be installed.",
    passwordTitle: "This document is protected", passwordLabel: "Password", passwordWrong: "That password is not correct.",
    linkTitle: "Open this link?", linkOpen: "Open in browser", linkBlocked: "Only web and email links can be opened.",
    errorTitle: "The document could not be opened", details: "Details", printFailed: "Printing could not be prepared.",
    pageFailed: "Page {page} could not be shown.",
    infoTitle: "Title", infoAuthor: "Author", infoModified: "Modified", infoFormat: "Format", infoSize: "Size", infoPages: "Pages", infoParts: "Chapters",
    noteDocx: "Pages follow the breaks Word saved in the file, or are worked out by the app when there are none. Positions and page count can differ from Word.",
    noteOdt: "Pages are worked out by the app, so positions and page count can differ from the original app.",
    noteRtf: "Pages are worked out by the app, so positions and page count can differ from the original app.",
    noteEpub: "Books have no fixed pages, so each part of the file, usually a chapter, is shown as one. Scripts inside the book are turned off.",
    noteHwp: "If this device lacks the document's fonts, similar ones are used, and line breaks and page count can differ from Hancom Office.",
    notePptx: "Animations and transitions are not played. Pictures and videos linked from outside the file are not loaded.",
    noteOdp: "Animations, transitions, sound and video are not played.",
    notePdf: "Form entry and scripts inside the document are turned off.",
    missing: "The file could not be found. It may have been moved, renamed or deleted.",
    tooLarge: "The file is too large. The limit is 200 MB.",
    tooLargeUnpacked: "This file was not opened because it would unpack to an unreasonable size.",
    encryptedOffice: "This kind of protection is not supported (rights management or an old kind of encryption). Remove it in the original app first.",
    legacyDoc: "The older .doc format is not supported. Save it as .docx or PDF in Word first.",
    legacyPpt: "The older .ppt format is not supported. Save it as .pptx or PDF in PowerPoint first.",
    protectedBook: "This book has copy protection (DRM). Open it in the app of the store it came from.",
    notYet: "This kind of OpenDocument file is not supported yet. Save it as PDF first.",
    spreadsheet: "Spreadsheets can be opened in Sheetview.",
    damaged: "The file is damaged or was not downloaded completely.",
    unknown: "This is not a supported document. PDF, HWP, HWPX, DOCX, ODT, RTF, PPTX, ODP and EPUB can be opened.",
    failed: "Something went wrong while reading the document. It may be damaged or use features that are not supported yet.",
  },
};

export const languages = Object.keys(texts);
export const textsOf = (language) => texts[language];

const KEY = "officeview.language";
let language;
let chosen = null;
try {
  if (localStorage.getItem(KEY) in texts) chosen = localStorage.getItem(KEY);
} catch { /* Storage can be turned off. */ }
followLanguage(chosen);
language = pageLanguage ?? chosen ?? "en";

export const t = (key, values = {}) =>
  texts[language][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);

export function applyLanguage(root = document) {
  document.documentElement.lang = language;
  for (const element of root.querySelectorAll("[data-t]")) element.textContent = t(element.dataset.t);
  for (const element of root.querySelectorAll("[data-t-title]")) {
    element.title = t(element.dataset.tTitle);
    element.setAttribute("aria-label", element.title);
  }
  for (const element of root.querySelectorAll("[data-t-label]")) element.setAttribute("aria-label", t(element.dataset.tLabel));
  for (const element of root.querySelectorAll("[data-t-placeholder]")) {
    element.placeholder = t(element.dataset.tPlaceholder);
    element.setAttribute("aria-label", element.placeholder);
  }
}

export function switchLanguage() {
  language = language === "ko" ? "en" : "ko";
  try { localStorage.setItem(KEY, language); } catch { /* Not kept. */ }
  applyLanguage();
}
