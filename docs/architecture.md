# Architecture

Static HTML, CSS and JavaScript in `web/`, wrapped by a small Tauri 2 shell in `src-tauri/`. There is no framework. `npm run vendor` fills `web/vendor` from pinned npm packages, and `npm run site` builds the web version from `web/`.

## Opening a document

1. `app.js` gets the bytes from a file input, a drop, or the desktop shell.
2. `formats.js` decides the type from the content and refuses what is not supported.
3. The matching engine is loaded. Engines are not loaded before they are needed.

| Format | Engine | Where it runs | What reaches the page |
| --- | --- | --- | --- |
| PDF | PDF.js | its own worker | a canvas and a text layer |
| HWP, HWPX | rhwp (WebAssembly) | `engines/hwp-worker.js` | SVG inside `<img>` and a text layer |
| DOCX | docx-preview | sandboxed frame | messages only |
| ODT | own converter (`frame/odt-entry.js`) | sandboxed frame | messages only |
| ODP | own converter (`frame/odp-entry.js`) | sandboxed frame | messages only |
| RTF | own reader (`frame/rtf-reader.js`, `frame/rtf-entry.js`) | sandboxed frame | messages only |
| EPUB | own reader (`frame/epub-entry.js`) | sandboxed frame | messages only |
| PPTX | pptx-renderer | sandboxed frame | messages only |

DOCX, ODT, RTF, EPUB, PPTX and ODP become HTML, so they are the risky ones. `engines/framed.js` puts them in an iframe with `sandbox="allow-scripts allow-modals"` and no `allow-same-origin`. The frame has an opaque origin and a policy without network access. `allow-modals` is there for printing. The frame code is bundled as classic scripts because module scripts would need CORS headers from an opaque origin.

## Web version

The desktop app uses `web/` as it is. `site/build.mjs` copies it to `dist/`, which GitHub Pages serves, and adds:

- a page for every format in English and Korean, with texts from `site/pages.mjs`, and a sitemap. `web/site.js` holds the code that only these pages use.
- a service worker (`site/sw.js`). It keeps the viewer on the first visit. The HWP engine and PDF data (over 30 MB) are kept on first use, or right away once the site is installed as an app. A new version takes over when all tabs are closed. Files are checked against hashes from the build.
- document frames that are complete in themselves. Service workers do not serve frames with an opaque origin, so `engines/framed.js` reads the file through the page and sets it as `srcdoc`. The page policy then applies to the frame as well, so it lists the hashes of the frame scripts.

The browser tests run against both `web/` and `dist/`.

## Views

Every view has the same methods: `setZoom`, `zoomBy`, `goTo`, `find`, `findStep`, `setSide`, `setPlace`, `back`, `print`, `focus` and `destroy`. A place is `{ page, ratio }`, how far the top of the view is down a page. `trail.js` keeps the places before each jump, and `places.js` the last one of each document.

- `paged-view.js` handles fixed-size pages. It is used directly for PDF and HWP and inside the frame for PPTX and ODP. Only pages near the viewport are drawn. The comment at the top lists what a document has to provide. `frame/slide-view.js` adds the full-screen presentation.
- `frame/page-fields.js` writes page numbers into DOCX pages after they are split. The file only holds the numbers of its last page.
- `frame/docx-shapes.js` draws the shapes, text boxes and groups of DOCX files, which the renderer leaves out. The renderer still draws the text and pictures in them, in a table that is taken apart afterwards. `frame/drawing-ml.js` reads the colours, fills and lines that charts and shapes share. `frame/docx-vml.js` reads the older form of these drawings (VML), with watermarks and the pictures of embedded objects, into the same model.
- `frame/word-art.js` bends words to a curve for DOCX, PPTX, ODT and ODP, and watermarks of RTF. It draws them as a picture, cut into thin upright slices that are each moved into place, and leaves the unseen letters in the page for search and selection.
- `frame/page-borders.js` draws page borders. Word does not store the small pictures of its art borders in the file, so signs of the same kind stand in for them.
- `frame/pptx-prepare.js` changes the parts of a presentation before the renderer sees them, for what it does not know: Windows drawings, old embedded objects, and automatic titles and backgrounds of charts. What needs the finished slide, such as bent words and tiled pictures, is only marked there and drawn by `frame/pptx-looks.js`. `frame/pptx-notes.js` reads speaker notes and comments.
- `frame/docx-tabs.js` finds the tab stops of DOCX paragraphs and their styles; `frame/tabs.js` sets the tabs of DOCX, ODT, ODP and RTF.
- `frame/flow-view.js` scrolls through sheets of HTML. DOCX, ODT, RTF and EPUB use it, because they do not store page positions. `frame/paginate.js` splits pages that are too tall, which is every document that was not last saved by Word. In long documents the browser lays out only the pages in view, except pages with something over their edge, which would be cut off.
- `engines/framed.js` forwards the same methods into the frame.

Search (`find.js`) drops white space because PDF and HWP split lines into many runs. Matches keep their run and offset, and are painted with the CSS Custom Highlight API. PPTX marks the whole text box instead.

## Desktop shell

The page never handles paths. `lib.rs` keeps the files the user chose and gives the page a number for each; `read_document` accepts only those numbers. Updates are downloaded and verified in `lib.rs` as well; the page only learns the version.

An update closes every window, and each window is a process of its own. Each keeps a file in `open/` with the path of its document, which Windows deletes when the process ends. Before the installer starts, these are gathered in `reopen.json`, and the new version, started with `--reopen`, opens them again (`reopen.rs`, which Sheetview, Markdown Viewer and Hanpen have as well). The page hands dropped files to WebView2 to learn where they are; without that they could not be opened again.

## Limits and decisions

- **Passwords:** `formats.js` recognizes protected Office and OpenDocument files, and `engines/unlock.js` opens them in a worker (`web/unlock/`) before the format is looked at again. The password and the opened document stay in memory. Not supported: rights management, RC4, and the Blowfish encryption of OpenOffice before 2010.
- **`.doc` and `.ppt`:** no light, maintained renderer exists. LibreOffice compiled to WebAssembly could do it, but the package is about 250 MB.
- **Equations in HWP:** see the comment in `hwp-worker.js`. It can go once rhwp is newer than 0.9.3.
- **OpenDocument:** `frame/opendocument.js` holds what ODT and ODP share: styles, text, lists, tables and shapes. `frame/shapes.js` works out shape outlines from the small formulas in the file, and `frame/fill.js` turns fills into CSS. `frame/embedded.js` draws sheets and texts embedded in these files from their cells, because the picture saved with them can be missing or old.
- **ODP text:** matches are highlighted in the slide itself. The slide is built again for searching, so a slide must always produce the same text in the same order.
- **Charts:** `frame/chart.js` draws a model as SVG text and needs no DOM. `frame/ooxml-chart.js` and `frame/odf-chart.js` make the model for DOCX, ODT and ODP. PPTX charts are drawn by its own renderer. `frame/trend.js` works out trend lines and error bars. Three-dimensional charts are drawn flat.
- **Notes:** each format gives a list of `{ kind, text, author, date, page }`, where `page` is something `goTo` understands. Framed formats send it with `opened`; PDF and HWP find theirs after the document is on screen. The text is shown as text only.
- **WMF and EMF:** (DOCX, PPTX, ODT, ODP, RTF) `frame/metafile.js` reads the records and `frame/gdi.js` turns the drawing calls into SVG. EMF+ is not read, so files without the usual EMF copy show as missing. `frame/svm.js` reads the form LibreOffice uses (StarView metafiles) for the same surface, and `frame/tiff.js` turns TIFF pictures into PNG.
- **DOCX:** `frame/docx-prepare.js` swaps charts and Windows drawings for SVG pictures inside the file before docx-preview reads it. Equations, marks of footnotes, column breaks, column widths, heading rows and descriptions of pictures become bookmarks there, which come out as empty elements that `docx-entry.js` finds again.
- **Equations:** `frame/math.js` turns the equations of Word into MathML text and needs no DOM. RTF has the same elements under the same names, so `rtf-reader.js` only collects them. OpenDocument holds MathML already.
- **Pages:** `frame/paginate.js` measures the text in one column, lays it out with `layoutPages()`, which needs no DOM, and then moves the pieces. A footnote takes room on the page of its mark; a long one goes on on the next pages. Long table rows are cut between the lines of their cells, `data-heading` rows are repeated, and a cell at the edge of a page takes the line its neighbour had. Columns of different widths are measured once for each width, and there table rows stay whole.
- **RTF:** `rtf-reader.js` has no DOM, so Node can test it.
- **ODT:** the library that was tried dropped headers, frames and headings, so the converter is our own.
- **Printing:** a drawn PDF page is a bitmap of about 14 MB, so each one is turned into a picture file before the next is drawn. `paper.js` gives every page size a named `@page`.
- **EPUB:** `frame/epub-fonts.js` undoes the mixing of fonts with the id of the book; any other encryption counts as copy protection. Existing reader libraries show chapters in same-origin frames, which would give a book access to the app, so chapters are placed in the sandboxed frame instead. `@scope` keeps the styles of each chapter apart, and links carry the chapter number because ids repeat.
