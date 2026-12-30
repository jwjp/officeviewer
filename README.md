# Officeview

**English** | [한국어](README.ko.md)

An open-source, read-only viewer for PDF, Hangul (HWP and HWPX), Word (DOCX), OpenDocument (ODT and ODP), RTF, PowerPoint (PPTX) and EPUB documents. The web version and the Windows app share the same screen. Files are read on your device and never sent anywhere.

[Open the web version](https://jiwon.io/officeviewer/)

## Formats

| Format | Extensions | Good to know |
| --- | --- | --- |
| PDF | `.pdf` | Protected files work. Form entry and scripts inside documents are off |
| Hangul | `.hwp` `.hwpx` | HWP 3.0, 5.0 and HWPX, including protected files. Without the document's fonts, similar ones are used, so line breaks and page count can differ |
| Word | `.docx` `.docm` `.dotx` | Pages follow the breaks Word saved in the file, or are worked out by the app when there are none. Positions and page count can differ from Word |
| OpenDocument text | `.odt` `.ott` | Pages are worked out by the app |
| Rich text | `.rtf` | Pages are worked out by the app |
| PowerPoint | `.pptx` `.pptm` `.ppsx` `.potx` | Animations and transitions are not played |
| OpenDocument presentation | `.odp` `.otp` | Animations, transitions, sound and video are not played |
| E-book | `.epub` | Shown by chapter instead of by page. Scripts inside the book are turned off |

The size limit is 200 MB. Macros never run. PDF, HWP, Word, PowerPoint and OpenDocument files with a password open when you enter it. Older `.doc` and `.ppt` files, copy-protected (DRM) books, and Office files under rights management (IRM) are not supported; the app says so when you open one. For spreadsheets, use [Sheetview](https://github.com/jwjp/sheetviewer).

When the exact layout matters, such as for a formal submission, check the document in the program that made it.

## Features

- Page navigation, fit to width or page, zoom from 10% to 500%
- Search across the document, ignoring case and spacing
- Text selection and copying
- Links and contents lead to the exact place, `Alt+Left` leads back, and a document opens where you stopped reading
- PDF pages can be turned
- Page previews (PDF, Hangul, presentations) and a table of contents when the document has one
- Comments and speaker notes in a list that leads to their place
- Printing, and full-screen presentation for PowerPoint and ODP
- English and Korean, and a dark screen that follows the system
- Web version: works offline after the first visit (HWP after the first HWP file) and can be installed from the browser menu
- Windows app: "Open with" registration and recent documents

Shortcuts: `Ctrl+O` open, `Ctrl+F` find, `F3` and `Shift+F3` next and previous match, `Ctrl+P` print, `Ctrl` with `+`, `-` or `0` for zoom, `Alt+Left` back after a link. In the Windows app, `F5` starts a presentation.

## Windows app

Download the installer from [GitHub Releases](https://github.com/jwjp/officeviewer/releases). It is not code-signed, so SmartScreen may warn; you can compare the file with `SHA256SUMS.txt`. Installing it does not change your default apps.

When it starts, the app asks GitHub for a newer version. Updates are checked against a signature and installed only when you choose **Install update**. The app uses the internet for nothing else.

To build it yourself, install Node.js and the [Tauri prerequisites](https://tauri.app/start/prerequisites/), then run:

```sh
npm ci --ignore-scripts
npm run desktop:build
```

The installer appears in `src-tauri/target/release/bundle/nsis/`. Releases are described in [docs/releasing.md](docs/releasing.md).

## How documents are kept contained

- The type is decided from the content, not the extension.
- HWP files are read in a separate worker and shown as images, where scripts and network access are off.
- Other files are turned into web pages, which are shown in a sandboxed frame with no access to the app, its storage or the network. Pictures and videos linked from outside the file are not loaded.
- Only web and email links work, and the address is shown before anything opens.
- To continue where you stopped, the app keeps page numbers for the last 50 documents on your device, under a fingerprint and without names or text. **Clear list** in the Windows app removes them too.
- In the Windows app, the page can read only files you chose and recent documents.

Please report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Development

```sh
npm ci --ignore-scripts
npm run vendor        # builds web/vendor from the npm packages
npm run serve         # http://127.0.0.1:4174
npm run site          # builds the web version in dist/
npm test
npx playwright install chromium
npm run test:browser
```

`web/vendor` is not committed. Run `npm run vendor` again after changing a renderer or `web/frame/`, and `npm run site` before the browser tests. Set `PLAYWRIGHT_CHANNEL=msedge` to test with an installed Edge. The structure is described in [docs/architecture.md](docs/architecture.md).

If you attach a document to an issue, remove personal information first.

## License

Officeview is [MIT](LICENSE) licensed. Rendering is possible thanks to:

- [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0)
- [rhwp](https://github.com/edwardkim/rhwp) (MIT)
- [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) (Apache-2.0)
- [pptx-renderer](https://github.com/aiden0z/pptx-renderer) (Apache-2.0)
- [JSZip](https://github.com/Stuk/jszip) (MIT)
- [noble-ciphers](https://github.com/paulmillr/noble-ciphers) and [noble-hashes](https://github.com/paulmillr/noble-hashes) (MIT)

Their license texts are included in the built `web/vendor`. Officeview is not affiliated with Hancom, Microsoft or Adobe.
