// Texts of the pages that exist only in the web version. Every entry has the same shape in both languages.

export const site = "https://jiwon.io/officeviewer/";

/** Texts that every page shares. */
export const shared = {
  en: {
    can: "What you can do", know: "Good to know", more: "Other formats", home: "All formats",
    privacy: "Your browser opens the file itself. Nothing is uploaded, and no account is needed.",
    offline: "After the first visit the viewer also works without an internet connection. Install it from the browser menu to open it like an app.",
    windows: "Windows app", source: "Source code",
  },
  ko: {
    can: "할 수 있는 일", know: "알아 둘 점", more: "다른 형식", home: "모든 형식",
    privacy: "브라우저가 파일을 직접 엽니다. 파일을 서버로 올리지 않고, 가입도 필요 없습니다.",
    offline: "한 번 방문한 뒤에는 인터넷 없이도 쓸 수 있습니다. 브라우저 메뉴에서 설치하면 앱처럼 열 수 있습니다.",
    windows: "Windows 앱", source: "소스 코드",
  },
};

/** The first page has an empty path. The others are the address of the page. */
export const pages = [
  {
    path: "",
    en: {
      title: "Officeview: open HWP, DOCX, PPTX and PDF files in your browser",
      description: "A free, open-source viewer for PDF, HWP, HWPX, DOCX, ODT, RTF, PPTX, ODP and EPUB. Files are opened on your device and never uploaded.",
      intro: "Officeview opens documents for reading, without the program that made them.",
      can: ["Read, search, copy text and print", "Open files protected with a password, if you know it", "Show PowerPoint and ODP slides full screen"],
      know: ["Files are never changed. This is a viewer, not an editor.", "Files up to 200 MB can be opened.", "When the exact layout matters, check the document in the program that made it."],
    },
    ko: {
      title: "Officeview: HWP, DOCX, PPTX, PDF 문서 뷰어",
      description: "PDF, HWP, HWPX, DOCX, ODT, RTF, PPTX, ODP, EPUB을 설치 없이 여는 무료 오픈소스 뷰어입니다. 파일은 기기 안에서만 열리고 업로드되지 않습니다.",
      intro: "문서를 만든 프로그램이 없어도 브라우저에서 바로 읽을 수 있습니다.",
      can: ["읽기, 찾기, 글자 복사, 인쇄", "암호를 알면 암호가 걸린 파일도 열기", "PowerPoint와 ODP 슬라이드를 전체 화면으로 보기"],
      know: ["보기 전용이라 파일을 고치지 않습니다.", "200MB까지 열 수 있습니다.", "제출용 문서처럼 배치가 중요하면 원래 프로그램에서도 확인하세요."],
    },
  },
  {
    path: "hwp", name: "HWP · HWPX",
    en: {
      title: "HWP viewer: open HWP and HWPX files online | Officeview",
      description: "Open Korean HWP and HWPX documents in your browser without Hancom Office. Free, open source, and the file never leaves your device.",
      heading: "Open HWP and HWPX files",
      intro: "HWP is the document format of Hancom Office (Hangul), used widely by Korean schools, companies and government offices. You can read these files here on any system, without installing Hancom Office.",
      can: ["Open HWP 3.0, HWP 5.0 and HWPX files", "Open files protected with a password, if you know it", "Search the text, ignoring spaces, and copy it", "Print, or save as PDF from the print window"],
      know: ["The first HWP file takes longer, because the engine that reads them has to load. After that it is kept for use without a connection.", "If your device lacks the fonts of the document, similar ones are used. Line breaks and the page count can then differ from Hancom Office."],
    },
    ko: {
      title: "HWP 뷰어: 한글 파일(HWP, HWPX) 온라인으로 열기 | Officeview",
      description: "한컴오피스 없이 브라우저에서 HWP와 HWPX 파일을 엽니다. 무료 오픈소스이며 파일은 기기 밖으로 나가지 않습니다.",
      heading: "한글 파일(HWP, HWPX) 열기",
      intro: "한컴오피스를 설치하지 않아도 공공기관, 학교, 회사에서 받은 한글 파일을 바로 읽을 수 있습니다. Windows가 아닌 기기에서도 브라우저만 있으면 됩니다.",
      can: ["HWP 3.0, HWP 5.0, HWPX 파일 열기", "암호를 알면 암호가 걸린 파일도 열기", "띄어쓰기와 상관없이 찾고 글자 복사하기", "인쇄하거나 인쇄 창에서 PDF로 저장하기"],
      know: ["첫 한글 파일은 문서를 읽는 엔진을 불러오느라 조금 더 걸립니다. 그 뒤에는 인터넷 없이도 열립니다.", "문서에 쓰인 글꼴이 기기에 없으면 비슷한 글꼴로 표시되어 줄바꿈과 쪽수가 한글과 다를 수 있습니다."],
    },
  },
  {
    path: "docx", name: "DOCX",
    en: {
      title: "DOCX viewer: open Word documents online | Officeview",
      description: "Read Word DOCX files in your browser without Microsoft Office. Tables, pictures, charts and footnotes are shown, and nothing is uploaded.",
      heading: "Open Word documents (DOCX)",
      intro: "Read a Word document without Microsoft Office and without sending it to an online service.",
      can: ["Open DOCX, DOCM and DOTX files", "See tables, pictures, shapes, text boxes, charts, equations, headers and footnotes", "Jump between headings with the table of contents", "Read the comments in a list", "Search, copy text and print", "Open files protected with a password, if you know it"],
      know: ["Pages follow the breaks Word saved in the file. Positions and the page count can differ from Word.", "Macros never run.", "Older DOC files cannot be opened."],
    },
    ko: {
      title: "DOCX 뷰어: 워드 파일 온라인으로 열기 | Officeview",
      description: "Microsoft Office 없이 브라우저에서 워드(DOCX) 파일을 읽습니다. 표, 그림, 차트, 각주까지 표시하고 파일은 업로드하지 않습니다.",
      heading: "워드 파일(DOCX) 열기",
      intro: "Microsoft Office가 없어도, 온라인 서비스에 파일을 올리지 않고도 워드 문서를 읽을 수 있습니다.",
      can: ["DOCX, DOCM, DOTX 파일 열기", "표, 그림, 도형, 글상자, 차트, 수식, 머리글, 각주 보기", "목차로 제목 사이 이동하기", "메모를 목록으로 보기", "찾기, 글자 복사, 인쇄", "암호를 알면 암호가 걸린 파일도 열기"],
      know: ["쪽 나눔은 Word가 파일에 저장한 표시를 따릅니다. 쪽 위치와 쪽수가 Word와 다를 수 있습니다.", "매크로는 실행하지 않습니다.", "구형 DOC 파일은 열 수 없습니다."],
    },
  },
  {
    path: "pptx", name: "PPTX",
    en: {
      title: "PPTX viewer: open PowerPoint files online | Officeview",
      description: "View and present PowerPoint PPTX files in your browser without Microsoft Office. Free, open source, and nothing is uploaded.",
      heading: "Open PowerPoint files (PPTX)",
      intro: "Look through a slide deck, or present it full screen, on a computer without PowerPoint.",
      can: ["Open PPTX, PPTM, PPSX and POTX files", "Present full screen", "Move around with slide previews", "Read speaker notes and comments", "Search the slides and print them", "Open files protected with a password, if you know it"],
      know: ["Animations and transitions are not played.", "Pictures and videos linked from outside the file are not loaded.", "Older PPT files cannot be opened."],
    },
    ko: {
      title: "PPTX 뷰어: 파워포인트 파일 온라인으로 열기 | Officeview",
      description: "PowerPoint 없이 브라우저에서 PPTX 슬라이드를 보고 발표합니다. 무료 오픈소스이며 파일은 업로드하지 않습니다.",
      heading: "파워포인트 파일(PPTX) 열기",
      intro: "PowerPoint가 없는 컴퓨터에서도 슬라이드를 훑어보거나 전체 화면으로 발표할 수 있습니다.",
      can: ["PPTX, PPTM, PPSX, POTX 파일 열기", "전체 화면으로 발표하기", "슬라이드 미리보기로 이동하기", "발표자 노트와 메모 보기", "슬라이드에서 찾기와 인쇄", "암호를 알면 암호가 걸린 파일도 열기"],
      know: ["애니메이션과 전환 효과는 재생하지 않습니다.", "외부에 연결된 그림과 영상은 불러오지 않습니다.", "구형 PPT 파일은 열 수 없습니다."],
    },
  },
  {
    path: "pdf", name: "PDF",
    en: {
      title: "PDF viewer: read PDF files without uploading them | Officeview",
      description: "Open, search and print PDF files in your browser. The file stays on your device and scripts inside it never run.",
      heading: "Open PDF files",
      intro: "Read a PDF that should stay private. The file is opened on your device, and scripts inside it are turned off.",
      can: ["Open protected PDF files with their password", "Search across the document and copy text", "Move around with page previews and the table of contents", "Print"],
      know: ["Forms are shown but cannot be filled in.", "Scanned pages are pictures, so their text cannot be searched unless the file includes it.", "Web links are shown before they open."],
    },
    ko: {
      title: "PDF 뷰어: 업로드 없이 PDF 읽기 | Officeview",
      description: "브라우저에서 PDF를 열고, 찾고, 인쇄합니다. 파일은 기기 안에만 있고 문서에 포함된 스크립트는 실행하지 않습니다.",
      heading: "PDF 파일 열기",
      intro: "밖으로 보내고 싶지 않은 PDF를 읽기에 알맞습니다. 파일은 기기 안에서만 열리고, 문서에 포함된 스크립트는 실행하지 않습니다.",
      can: ["암호가 걸린 PDF를 암호로 열기", "문서 전체에서 찾고 글자 복사하기", "쪽 미리보기와 목차로 이동하기", "인쇄하기"],
      know: ["양식은 보이지만 입력할 수 없습니다.", "스캔한 쪽은 그림이라, 파일에 글자 정보가 없으면 찾기가 되지 않습니다.", "웹 링크는 열기 전에 주소를 보여 줍니다."],
    },
  },
  {
    path: "odt", name: "ODT",
    en: {
      title: "ODT viewer: open OpenDocument text online | Officeview",
      description: "Read ODT documents from LibreOffice and OpenOffice in your browser, with tables, drawings and charts. Nothing is uploaded.",
      heading: "Open OpenDocument text (ODT)",
      intro: "ODT is the text format of LibreOffice and OpenOffice. You can read it here without installing either of them.",
      can: ["Open ODT and OTT files", "See tables, pictures, drawings and charts", "Jump between headings with the table of contents", "Read the comments in a list", "Search, copy text and print", "Open files protected with a password, if you know it"],
      know: ["Pages are worked out by the viewer, so positions and the page count can differ."],
    },
    ko: {
      title: "ODT 뷰어: OpenDocument 문서 온라인으로 열기 | Officeview",
      description: "LibreOffice와 OpenOffice로 만든 ODT 문서를 브라우저에서 읽습니다. 표, 도형, 차트를 표시하고 파일은 업로드하지 않습니다.",
      heading: "OpenDocument 문서(ODT) 열기",
      intro: "ODT는 LibreOffice와 OpenOffice의 문서 형식입니다. 두 프로그램을 설치하지 않아도 읽을 수 있습니다.",
      can: ["ODT, OTT 파일 열기", "표, 그림, 도형, 차트 보기", "목차로 제목 사이 이동하기", "메모를 목록으로 보기", "찾기, 글자 복사, 인쇄", "암호를 알면 암호가 걸린 파일도 열기"],
      know: ["쪽 나눔은 뷰어가 계산하므로 쪽 위치와 쪽수가 다를 수 있습니다."],
    },
  },
  {
    path: "odp", name: "ODP",
    en: {
      title: "ODP viewer: open OpenDocument presentations online | Officeview",
      description: "View and present ODP slides from LibreOffice Impress in your browser. Free, open source, and nothing is uploaded.",
      heading: "Open OpenDocument presentations (ODP)",
      intro: "ODP is the slide format of LibreOffice Impress. You can look through the slides or present them without installing LibreOffice.",
      can: ["Open ODP and OTP files", "Present full screen", "Move around with slide previews", "Read speaker notes and comments", "Search the slides and print them", "Open files protected with a password, if you know it"],
      know: ["Animations, transitions, sound and video are not played."],
    },
    ko: {
      title: "ODP 뷰어: OpenDocument 발표 자료 온라인으로 열기 | Officeview",
      description: "LibreOffice Impress로 만든 ODP 슬라이드를 브라우저에서 보고 발표합니다. 무료 오픈소스이며 파일은 업로드하지 않습니다.",
      heading: "OpenDocument 발표 자료(ODP) 열기",
      intro: "ODP는 LibreOffice Impress의 슬라이드 형식입니다. LibreOffice를 설치하지 않아도 슬라이드를 보거나 발표할 수 있습니다.",
      can: ["ODP, OTP 파일 열기", "전체 화면으로 발표하기", "슬라이드 미리보기로 이동하기", "발표자 노트와 메모 보기", "슬라이드에서 찾기와 인쇄", "암호를 알면 암호가 걸린 파일도 열기"],
      know: ["애니메이션과 전환 효과, 소리와 영상은 재생하지 않습니다."],
    },
  },
  {
    path: "rtf", name: "RTF",
    en: {
      title: "RTF viewer: open rich text files online | Officeview",
      description: "Read RTF documents in your browser, with tables, pictures and text in many languages. Nothing is uploaded.",
      heading: "Open rich text files (RTF)",
      intro: "RTF is an older format that many programs still export. Text in older character sets, such as Korean, Japanese or Cyrillic, is read as well.",
      can: ["See formatted text, lists, tables and pictures", "Search, copy text and print"],
      know: ["Pages are worked out by the viewer, so positions and the page count can differ."],
    },
    ko: {
      title: "RTF 뷰어: RTF 파일 온라인으로 열기 | Officeview",
      description: "브라우저에서 RTF 문서를 읽습니다. 표와 그림, 여러 언어의 글자를 표시하고 파일은 업로드하지 않습니다.",
      heading: "RTF 파일 열기",
      intro: "RTF는 여러 프로그램이 내보내는 오래된 문서 형식입니다. 한국어, 일본어, 키릴 문자처럼 옛 문자 집합으로 저장된 글자도 읽습니다.",
      can: ["서식 있는 글, 목록, 표, 그림 보기", "찾기, 글자 복사, 인쇄"],
      know: ["쪽 나눔은 뷰어가 계산하므로 쪽 위치와 쪽수가 다를 수 있습니다."],
    },
  },
  {
    path: "epub", name: "EPUB",
    en: {
      title: "EPUB reader: open e-books online | Officeview",
      description: "Read EPUB books in your browser by chapter, with a table of contents and search. The book stays on your device.",
      heading: "Open e-books (EPUB)",
      intro: "Open an EPUB book without adding it to a library or an account.",
      can: ["Read chapter by chapter", "Use the table of contents of the book", "Search the whole book", "Copy text and print"],
      know: ["Books have no fixed pages, so the page number counts chapters.", "Books with copy protection (DRM) open only in the app of the store they came from.", "Scripts inside the book are turned off."],
    },
    ko: {
      title: "EPUB 뷰어: 전자책 온라인으로 열기 | Officeview",
      description: "브라우저에서 EPUB 전자책을 장 단위로 읽습니다. 목차와 찾기를 지원하고 책 파일은 기기 안에만 있습니다.",
      heading: "전자책(EPUB) 열기",
      intro: "서재나 계정에 추가하지 않고 EPUB 파일을 바로 열어 읽을 수 있습니다.",
      can: ["장 단위로 읽기", "책의 목차로 이동하기", "책 전체에서 찾기", "글자 복사와 인쇄"],
      know: ["전자책은 쪽이 정해져 있지 않아 쪽 번호 대신 장을 셉니다.", "복제 방지(DRM)가 걸린 책은 구입한 서점의 앱에서만 열립니다.", "책에 포함된 스크립트는 실행하지 않습니다."],
    },
  },
];
