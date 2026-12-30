import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { lockOdf, lockOffice, makeArticleDocx, makeColumnRtf, makeDocx, makeDrawingDocx, makeDressedOdt, makeDressedPptx, makeEpub, makeHwp, makeLongDocx, makeNoted, makeNumberedDocx, makeOdp, makeOdt, makePdf, makePptx, makeRtf, makeShapesDocx, makeShapesRtf, makeTableDocx, makeVmlDocx, makeWordArtDocx, makeTabsDocx } from "./fixtures.mjs";

const frameOf = (page) => page.frameLocator(".document-frame");
const highlights = (target) => target.evaluate(() => CSS.highlights.get("find")?.size ?? 0);

/** Opens a document and fails the test on page errors or outside requests. */
async function open(page, name, buffer) {
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(error.message));
  page.on("request", (request) => {
    if (!/^(http:\/\/127\.0\.0\.1:|blob:|data:)/.test(request.url())) page.problems.push(request.url());
  });
  await page.goto("/");
  await page.setInputFiles("#fileInput", { name, mimeType: "application/octet-stream", buffer });
}

test.afterEach(({ page }) => expect(page.problems ?? []).toEqual([]));

test("PDF: pages, zoom, text search and links", async ({ page }) => {
  await open(page, "sample.pdf", makePdf(["Alpha one", "Beta two", "Alpha three"]));
  await expect(page.locator("#pageCount")).toHaveText("/ 3");
  await expect(page.locator(".page canvas").first()).toBeVisible();

  await page.fill("#findInput", "alpha");
  await expect(page.locator("#findCount")).toHaveText("1/2");
  await page.press("#findInput", "Enter");
  await expect(page.locator("#findCount")).toHaveText("2/2");
  await expect(page.locator("#pageInput")).toHaveValue("3");
  expect(await highlights(page)).toBeGreaterThan(0);

  await page.selectOption("#zoomSelect", "0.5");
  await expect.poll(() => page.locator(".page").first().evaluate((element) => Math.round(element.offsetWidth))).toBe(408);
  await page.fill("#pageInput", "1");
  await page.press("#pageInput", "Enter");
  await page.locator(".page-link").first().click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/page1");
});

test("PDF: links lead to their place and there is a way back", async ({ page }) => {
  await open(page, "jump.pdf", makePdf(["One", "Two", "Three", "Four"], { jump: true, about: true }));
  await page.selectOption("#zoomSelect", "1");
  await expect(page.locator("#backButton")).toBeHidden();
  await page.locator(".page-link").nth(1).click();
  await expect(page.locator("#pageInput")).toHaveValue("4");
  // 700 points above the bottom of 792, in pixels, less the space above.
  const down = () => page.locator(".scroller").evaluate((scroller) => Math.round(scroller.scrollTop - scroller.querySelectorAll(".page")[3].offsetTop));
  await expect.poll(down).toBe(Math.round((92 * 96) / 72 - 16));
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#pageInput")).toHaveValue("1");
  await expect(page.locator("#backButton")).toBeHidden();

  await page.click("#infoButton");
  await expect(page.locator("#infoTitle")).toHaveText("A plain title");
  await expect(page.locator("#infoAuthor")).toHaveText("Someone");
  await expect(page.locator("#infoModified")).toContainText("2026");
});

test("PDF: pages turn with their text, links and previews", async ({ page }) => {
  await open(page, "turn.pdf", makePdf(["Alpha", "Beta"]));
  await page.selectOption("#zoomSelect", "1");
  await page.click("#pagesButton");
  await page.click("#rotateButton");
  const first = page.locator(".page").first();
  await expect.poll(() => first.evaluate((element) => [element.offsetWidth, element.offsetHeight])).toEqual([1056, 816]);
  await expect.poll(() => first.locator("canvas").evaluate((canvas) => canvas.width > canvas.height)).toBe(true);
  await expect.poll(() => page.locator(".thumb-page").first().evaluate((box) => box.offsetWidth > box.offsetHeight)).toBe(true);
  // The link was near the top left and is now near the top right.
  const link = await first.locator(".page-link").evaluate((element) => [element.offsetLeft / 1056, element.offsetTop / 816]);
  expect(link[0]).toBeGreaterThan(0.7);
  expect(link[1]).toBeLessThan(0.3);
  await page.fill("#findInput", "beta");
  await expect(page.locator("#findCount")).toHaveText("1/1");
  await expect(page.locator("#pageInput")).toHaveValue("2");
  // Text runs downwards.
  const text = page.locator(".page").nth(1).locator(".textLayer span").first();
  await expect.poll(async () => { const box = await text.boundingBox(); return box.height > box.width; }).toBe(true);
});

test("Ctrl and the wheel keep the place under the pointer", async ({ page }) => {
  await open(page, "long.pdf", makePdf(Array.from({ length: 40 }, (_, index) => `Page ${index + 1}`)));
  await page.selectOption("#zoomSelect", "1");
  await page.fill("#pageInput", "38");
  await page.press("#pageInput", "Enter");
  await expect(page.locator("#pageInput")).toHaveValue("38");
  const spot = () => page.evaluate(() => {
    const element = document.elementsFromPoint(640, 500).find((item) => item.classList.contains("page"));
    const box = element.getBoundingClientRect();
    return [Number(element.dataset.page), (500 - box.top) / box.height, (640 - box.left) / box.width];
  });
  const before = await spot();
  await page.mouse.move(640, 500);
  await page.keyboard.down("Control");
  for (let step = 0; step < 4; step += 1) await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect.poll(async () => Number.parseInt(await page.locator("#zoomNow").textContent(), 10)).toBeGreaterThan(140);
  const after = await spot();
  expect(after[0]).toBe(before[0]);
  expect(Math.abs(after[1] - before[1])).toBeLessThan(0.01);
  expect(Math.abs(after[2] - before[2])).toBeLessThan(0.01);
});

test("a document opens where it was left, until the list is forgotten", async ({ page }) => {
  const [pdf, book] = [makePdf(["One", "Two", "Three", "Four"]), await makeEpub()];
  await open(page, "a.pdf", pdf);
  await page.fill("#pageInput", "3");
  await page.press("#pageInput", "Enter");
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem("officeview.places") ?? "[]").map(([, number]) => number));
  await expect.poll(kept).toEqual([2]);
  await page.setInputFiles("#fileInput", { name: "b.epub", mimeType: "", buffer: book });
  await expect(page.locator("#outlineButton")).toBeVisible();
  await expect(page.locator("#notice")).toBeHidden();
  await page.fill("#pageInput", "2");
  await page.press("#pageInput", "Enter");
  await expect.poll(kept).toEqual([1, 2]);
  // Neither names nor contents are stored.
  expect(await page.evaluate(() => localStorage.getItem("officeview.places"))).toMatch(/^\[(\["[\da-f]{24}",\d+,-?[\d.]+\],?)+\]$/);
  await page.reload();
  for (const [name, buffer, number] of [["renamed.pdf", pdf, "3"], ["b.epub", book, "2"]]) {
    await page.setInputFiles("#fileInput", { name, mimeType: "", buffer });
    await expect(page.locator("#fileName")).toHaveText(name);
    await expect(page.locator("#pageInput")).toHaveValue(number);
    await expect(page.locator("#notice")).toHaveText("Continued where you stopped last time.");
  }
});

test("PDF: thumbnails move to a page", async ({ page }) => {
  await open(page, "sample.pdf", makePdf(["One", "Two", "Three"]));
  await page.click("#pagesButton");
  await expect(page.locator(".thumb canvas")).toHaveCount(3);
  await page.locator(".thumb").nth(2).click();
  await expect(page.locator("#pageInput")).toHaveValue("3");
});

for (const format of ["hwp", "hwpx"]) {
  test(`${format.toUpperCase()}: page image, selectable text and search`, async ({ page }) => {
    await open(page, `문서.${format}`, await makeHwp("안녕하세요 한글 문서입니다", { format }));
    await expect(page.locator("#pageCount")).toHaveText("/ 1");
    await expect.poll(() => page.locator(".page img").evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator(".hwp-text")).toContainText("한글 문서");
    await page.fill("#findInput", "한글문서");
    await expect(page.locator("#findCount")).toHaveText("1/1");
    expect(await highlights(page)).toBe(1);
  });
}

test("HWP: web links open after a question", async ({ page }) => {
  await open(page, "link.hwp", await makeHwp("여기를 눌러 주세요", { link: { start: 0, end: 3, uri: "https://example.com/hwp" } }));
  const link = page.locator(".hwp-text .page-link");
  await expect(link).toHaveCount(1);
  const [width, all] = await page.locator(".hwp-text").evaluate((layer) => [layer.querySelector("a").offsetWidth, layer.offsetWidth]);
  expect(width).toBeGreaterThan(10);
  expect(width).toBeLessThan(all / 4);
  await link.click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/hwp");
});

test("HWP: a protected document asks again after a wrong password", async ({ page }) => {
  await open(page, "secret.hwp", await makeHwp("비밀 문서", { password: "open-sesame" }));
  await expect(page.locator("#passwordDialog")).toBeVisible();
  await page.fill("#passwordInput", "wrong");
  await page.press("#passwordInput", "Enter");
  await expect(page.locator("#passwordWrong")).toBeVisible();
  await page.fill("#passwordInput", "open-sesame");
  await page.press("#passwordInput", "Enter");
  await expect(page.locator(".hwp-text")).toContainText("비밀 문서");
});

test("HWP: cancelling the password returns to the start", async ({ page }) => {
  await open(page, "secret.hwp", await makeHwp("비밀", { password: "1234" }));
  await page.click("#passwordCancel");
  await expect(page.locator("#welcome")).toBeVisible();
  await expect(page.locator("#problem")).toBeHidden();
});

test("DOCX: pages, contents, search and links stay in the sandbox", async ({ page }) => {
  await open(page, "sample.docx", await makeDocx());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  await expect(page.locator(".document-frame")).toHaveAttribute("sandbox", "allow-scripts allow-modals");
  await expect(frameOf(page).locator("section.docx")).toHaveCount(2);
  await expect(frameOf(page).locator("iframe")).toHaveCount(0);

  await page.click("#outlineButton");
  await expect(page.locator("#outline button")).toHaveText(["첫 번째 제목"]);
  await page.fill("#findInput", "한글 문장");
  await expect(page.locator("#findCount")).toHaveText("1/2");
  await page.press("#findInput", "Enter");
  await expect(page.locator("#pageInput")).toHaveValue("2");

  // The script in the embedded HTML would have opened this dialog by now.
  await expect(page.locator("#linkDialog")).toBeHidden();
  await frameOf(page).getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/docx");
});

test("DOCX: only visible pages of a long document are laid out, and wide tables stay whole", async ({ page }) => {
  await open(page, "book.docx", await makeLongDocx(900, 80, 0, { wide: 14000 }));
  await expect(page.locator("#tools")).toBeVisible();
  const frame = frameOf(page);
  const read = () => frame.locator(".flow-body").evaluate((body) => [...body.querySelectorAll("section.sheet")].map((sheet) => ({
    height: sheet.offsetHeight, skipped: sheet.style.contentVisibility === "auto", table: Boolean(sheet.querySelector("table")),
  })));
  const before = await read();
  expect(before.length).toBeGreaterThan(30);
  // Skipping would cut off a table that is wider than the paper.
  for (const { skipped, table } of before) expect(skipped).toBe(!table);
  await page.fill("#findInput", "The end.");
  await expect(page.locator("#findCount")).toHaveText("1/1");
  await expect(page.locator("#pageInput")).toHaveValue(String(before.length));
  await page.fill("#pageInput", "20");
  await page.press("#pageInput", "Enter");
  await expect(page.locator("#pageInput")).toHaveValue("20");
  await expect.poll(() => frame.locator("section.sheet").nth(19).evaluate((sheet) => Math.round(sheet.getBoundingClientRect().top))).toBe(16);
  expect(await read()).toEqual(before);
});

test("DOCX: page numbers are those of the pages shown", async ({ page }) => {
  await open(page, "numbers.docx", await makeNumberedDocx());
  await expect(page.locator("#tools")).toBeVisible();
  const feet = await frameOf(page).locator(".flow-body").evaluate((body) => [...body.querySelectorAll("section.sheet")]
    .map((sheet) => [/First/.test(sheet.textContent) ? 1 : 2, sheet.querySelector("footer").textContent, getComputedStyle(sheet.querySelectorAll("footer p > span")[1]).fontWeight]));
  const [first, second] = [1, 2].map((part) => feet.filter((foot) => foot[0] === part).length);
  expect(first).toBeGreaterThan(1);
  expect(second).toBeGreaterThan(1);
  const roman = ["i", "ii", "iii", "iv", "v", "vi"];
  expect(feet).toEqual(feet.map(([part], index) => [part,
    part === 1 ? `Page ${roman[index]} of ${feet.length}, part ${first}.` : `Page ${index - first + 5} of ${feet.length}, part ${second}.`, "700"]));
});

test("DOCX: shapes, text boxes and groups", async ({ page }) => {
  await open(page, "shapes.docx", await makeShapesDocx());
  await expect(page.locator("#tools")).toBeVisible();
  const frame = frameOf(page);
  const group = frame.getByRole("group", { name: "Drawn group" });
  const box = frame.getByRole("group", { name: "Drawn box" });
  await expect(group).toContainText("In the box");
  await expect(group.locator("img")).toHaveCount(1);
  await expect(group.locator("path")).toHaveAttribute("fill", "#12ab34");
  await expect(box).toContainText("Round one");
  await expect(box.locator("path")).toHaveAttribute("fill", "#cd12ab");
  await expect(box).toHaveCSS("float", "right");
  // The text only moves, and what carried it is gone.
  const words = await frame.locator(".flow-body").evaluate((body) => ["In the box", "Round one", "Beside it.", "Filled in"].map((part) => body.textContent.split(part).length - 1));
  expect(words).toEqual([1, 1, 2, 1]);
  await expect(frame.locator("table")).toHaveCount(1);
  // In pixels at full size, from the edge of the page.
  const places = await group.evaluate((node) => {
    const sheet = node.closest("section").getBoundingClientRect();
    const scale = sheet.width / node.closest("section").offsetWidth;
    return [node, node.querySelector("img")].map((part) => {
      const { left, top, width, height } = part.getBoundingClientRect();
      return [left - sheet.left, top - sheet.top, width, height].map((size) => Math.round(size / scale));
    });
  });
  expect(places).toEqual([[100, 500, 400, 200], [300, 500, 200, 200]]);
  await page.fill("#findInput", "round one");
  await expect(page.locator("#findCount")).toHaveText("1/1");
});

test("DOCX: drawings, watermarks, objects and form boxes of older versions of Word", async ({ page }) => {
  await open(page, "old.docx", await makeVmlDocx());
  await expect(page.locator("#tools")).toBeVisible();
  const frame = frameOf(page);
  await expect(frame.locator("header .shape.behind text")).toHaveText("DRAFT");
  const group = frame.locator("article .shape.above");
  await expect(group).toContainText("Old box");
  // The top of the triangle is moved by its own setting, a quarter of the width.
  await expect(group.locator("path").first()).toHaveAttribute("d", "M50 0L0 200L200 200Z");
  await expect(group.locator("path").first()).toHaveAttribute("fill", "#12ab34");
  const picture = frame.getByRole("group", { name: "Embedded sheet" }).locator("img");
  expect(await picture.evaluate((image) => image.offsetWidth / image.parentElement.offsetWidth)).toBe(2);
  await expect(frame.locator("article")).toContainText("\u2612Yes\u2610No");
  // 24 points from the edge of the page.
  await expect(frame.locator(".page-border")).toHaveCSS("left", "32px");
  await expect(frame.locator(".page-border")).toHaveCSS("border-left-style", "double");
});

test("DOCX: bent words, drawings from PowerPoint and borders of pictures", async ({ page }) => {
  await open(page, "art.docx", await makeWordArtDocx());
  await expect(page.locator("#tools")).toBeVisible();
  const frame = frameOf(page);
  // The words are a picture; those that can be searched are there too, unseen.
  await expect(frame.locator(".shape > img")).toHaveCount(2);
  for (const image of await frame.locator(".shape > img").all()) await expect.poll(() => image.evaluate((node) => node.naturalWidth)).toBeGreaterThan(300);
  await expect(frame.locator(".shape-text.bent")).toHaveText(["Bent words", "Old arch"]);
  await expect(frame.locator(".bent span").first()).toHaveCSS("color", "rgba(0, 0, 0, 0)");
  const canvas = frame.locator(".shape", { has: page.locator('[fill="#abcdef"]') }).first();
  await expect(canvas).toContainText("Pasted");
  await expect(canvas.locator("span", { hasText: "Pasted" }).first()).toHaveCSS("font-size", "32px");
  // Twelve points wide, 24 points from the edge of the page.
  await expect(frame.locator(".page-border > div")).toHaveCount(4);
  await expect(frame.locator(".page-border > div").first()).toHaveCSS("height", "16px");
  await page.fill("#findInput", "bent words");
  await expect(page.locator("#findCount")).toHaveText("1/1");
});

test("DOCX: text after a tab is at its stop", async ({ page }) => {
  await open(page, "tabs.docx", await makeTabsDocx());
  await expect(page.locator("#tools")).toBeVisible();
  // Where the last words start and end, in twips from the margin.
  const places = await frameOf(page).locator("section.sheet").evaluate((sheet) => {
    const scale = sheet.getBoundingClientRect().width / 12000;
    return [...sheet.querySelectorAll("p")].map((paragraph) => {
      const range = new Range();
      range.selectNodeContents(paragraph.querySelector(".tab").parentElement.lastChild);
      const box = range.getBoundingClientRect();
      return [box.left, box.right].map((edge) => (edge - sheet.getBoundingClientRect().left) / scale - 1500);
    });
  });
  const near = (value, wanted) => expect(Math.abs(value - wanted)).toBeLessThan(40);
  near(places[0][1], 9000);
  near(places[1][0], 1500);
  near(places[2][1], 9000);
  await expect(frameOf(page).locator(".tab").first()).toHaveCSS("border-bottom-style", "dotted");
});

test("DOCX: a document without saved breaks is split into pages", async ({ page }) => {
  await open(page, "long.docx", await makeLongDocx(120, 80, 150));
  await expect(page.locator("#tools")).toBeVisible();
  const result = await frameOf(page).locator(".flow-body").evaluate((body) => {
    const pages = [...body.querySelectorAll("section.docx")];
    return {
      count: pages.length,
      heights: new Set(pages.map((item) => item.offsetHeight)).size,
      words: body.textContent.match(/wrapped words /g).length,
      text: body.textContent.match(/(Paragraph|Row|Line) \d+\.|The end\./g),
    };
  });
  expect(result.count).toBeGreaterThan(2);
  expect(result.heights).toBe(1);
  expect(result.words).toBe(1200);
  expect(result.text).toEqual([
    ...Array.from({ length: 120 }, (_, index) => `Paragraph ${index + 1}.`),
    ...Array.from({ length: 80 }, (_, index) => `Row ${index + 1}.`),
    ...Array.from({ length: 150 }, (_, index) => `Line ${index + 1}.`),
    "The end.",
  ]);
  await expect(page.locator("#pageCount")).toHaveText(`/ ${result.count}`);
});

test("DOCX: equations, footnotes and columns", async ({ page }) => {
  await open(page, "article.docx", await makeArticleDocx());
  await expect(page.locator("#tools")).toBeVisible();
  const frame = frameOf(page);
  await expect(frame.locator("math")).toHaveCount(2);
  await expect(frame.locator("math mfrac")).toHaveText("ab");
  await expect(frame.locator('math[display="block"] munderover')).toHaveText("∑in");
  const pages = await frame.locator(".flow-body").evaluate((body) => [...body.querySelectorAll("section.sheet")].map((sheet) => ({
    tall: sheet.offsetHeight - Number.parseFloat(getComputedStyle(sheet).minHeight),
    columns: [...sheet.querySelectorAll(".column")].map((column) => column.textContent.match(/Column \d+\./g)?.length ?? 0),
    lines: sheet.textContent.match(/Column \d+\./g) ?? [],
    notes: [...sheet.querySelectorAll("[data-note-for]")].map((note) => `${note.value} ${note.textContent.trim()}`),
    marks: [...sheet.querySelectorAll("[data-note]")].map((mark) => mark.nextElementSibling.textContent),
    end: sheet.textContent.includes("The end."),
  })));
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.every(({ tall }) => tall <= 1)).toBe(true);
  expect(pages.flatMap(({ lines }) => lines)).toEqual(Array.from({ length: 150 }, (_, index) => `Column ${index + 1}.`));
  expect(pages[0].notes).toEqual(["1 First note"]);
  expect(pages[0].marks).toEqual(["1"]);
  expect(pages.at(-1).notes).toEqual(["2 Second note"]);
  expect(pages.at(-1).marks).toEqual(["2"]);
  expect(pages.at(-1).end).toBe(true);
  // The last page of the stretch has columns of the same height.
  const last = pages.findLast(({ columns }) => columns.length).columns;
  expect(Math.abs(last[0] - last[1])).toBeLessThan(3);
});

test("DOCX: long tables, rows, notes and uneven columns go over pages", async ({ page }) => {
  await open(page, "table.docx", await makeTableDocx());
  await expect(page.locator("#pageCount")).toHaveText(/\/ \d+$/, { timeout: 20000 });
  const found = await frameOf(page).locator(".flow-body").evaluate((body) => {
    const sheets = [...body.querySelectorAll("section.sheet")];
    const shown = body.cloneNode(true);
    for (const row of shown.querySelectorAll(".repeated")) row.remove();
    const numbers = (name) => [...shown.textContent.matchAll(new RegExp(`${name} (\\d+)`, "g"))].map((match) => Number(match[1]));
    const tables = [...body.querySelectorAll("table")];
    const edge = (row, side) => getComputedStyle(row.cells[row.cells.length - 1])[`border${side}Color`];
    return {
      text: ["Row", "Long", "Short", "Side", "Part", "Note", "After"].map((name) => [name, numbers(name)]),
      headings: tables.map((table) => table.rows[0].textContent),
      cells: tables.every((table) => [...table.rows].every((row) => [...row.cells].filter((cell) => cell.style.display !== "none").length <= 2)),
      tops: tables.slice(1).map((table) => edge(table.rows[1], "Top")),
      bottoms: tables.map((table) => edge(table.rows[table.rows.length - 1], "Bottom")),
      tooTall: sheets.filter((sheet) => sheet.offsetHeight > parseFloat(getComputedStyle(sheet).minHeight) + 2).length,
      columns: [...sheets.at(-2).querySelectorAll(".column")].map((column) => Math.round(column.offsetWidth)),
      words: body.textContent.match(/wide words/g).length,
      ids: [...body.querySelectorAll("[id]")].map((element) => element.id).filter((id, index, all) => all.indexOf(id) !== index),
    };
  });
  const upTo = (count) => Array.from({ length: count }, (_, index) => index + 1);
  expect(found.text).toEqual([["Row", upTo(70)], ["Long", upTo(100)], ["Short", upTo(3)], ["Side", expect.any(Array)], ["Part", upTo(80)], ["Note", upTo(90)], ["After", upTo(5)]]);
  expect(found.text[3][1].toSorted((a, b) => a - b)).toEqual(upTo(75));
  expect(found.headings.length).toBeGreaterThan(4);
  expect(new Set(found.headings)).toEqual(new Set(["HeadingSecond"]));
  expect(found.cells).toBe(true);
  expect(new Set([...found.tops, ...found.bottoms])).toEqual(new Set(["rgb(255, 0, 0)"]));
  expect(found).toMatchObject({ tooTall: 0, words: 600, ids: [], columns: [167, expect.any(Number)] });
  await page.fill("#findInput", "Heading");
  await expect(page.locator("#findCount")).toHaveText("1/1");
});

for (const [name, make] of [
  ["secret.docx", async () => lockOffice(await makeDocx(), "맞는 암호")],
  ["secret.pptx", async () => lockOffice(await makePptx(["One", "Two"]), "맞는 암호", { agile: false })],
  ["secret.odt", async () => lockOdf(await makeOdt(), "맞는 암호", { whole: true })],
  ["secret.odp", async () => lockOdf(await makeOdp(), "맞는 암호")],
]) {
  test(`${name.slice(-4).toUpperCase()}: a protected document opens with its password`, async ({ page }) => {
    await open(page, name, await make());
    await expect(page.locator("#passwordDialog")).toBeVisible();
    await page.fill("#passwordInput", "틀린 암호");
    await page.press("#passwordInput", "Enter");
    await expect(page.locator("#passwordWrong")).toBeVisible();
    await page.fill("#passwordInput", "맞는 암호");
    await page.press("#passwordInput", "Enter");
    await expect(page.locator("#pageCount")).toHaveText(/\/ [2-3]$/);
    await expect(page.locator("#passwordInput")).toHaveValue("");
    await page.setInputFiles("#fileInput", { name, mimeType: "", buffer: await make() });
    await expect(page.locator("#passwordDialog")).toBeVisible();
    await page.click("#passwordCancel");
    await expect(page.locator("#welcome")).toBeVisible();
  });
}

test("RTF: columns of different widths on a page with other text", async ({ page }) => {
  await open(page, "columns.rtf", makeColumnRtf());
  await expect(page.locator("#pageCount")).toHaveText("/ 1");
  const found = await frameOf(page).locator("section.sheet").evaluate((sheet) => ({
    bands: [...sheet.querySelectorAll(":scope > article")].map((article) => article.textContent),
    columns: [...sheet.querySelectorAll(".column")].map((column) => [column.textContent, column.querySelector("p").offsetWidth]),
  }));
  expect(found).toEqual({ bands: ["Above", "LeftRight", "Below"], columns: [["Left", 167], ["Right", 401]] });
});

test("screens have no accessibility problems", async ({ page }) => {
  const script = await readFile(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8");
  const check = async () => {
    for (const target of page.frames()) {
      await target.evaluate(script);
      const found = await target.evaluate(async (inFrame) => {
        // The title of the document is outside of its frame.
        const { violations } = await axe.run(document, { iframes: false, rules: inFrame ? { "page-has-heading-one": { enabled: false } } : {} });
        return violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target.join(" ")).join(", ")}`);
      }, target !== page.mainFrame());
      expect(found).toEqual([]);
    }
  };
  await open(page, "sample.pdf", makePdf(["One", "Two"]));
  await expect(page.locator(".page canvas").first()).toBeVisible();
  await page.click("#pagesButton");
  await check();
  await page.click("#infoButton");
  await check();
  await page.keyboard.press("Escape");
  await page.setInputFiles("#fileInput", { name: "a.docx", mimeType: "", buffer: await makeDocx() });
  await expect(page.locator("#outlineButton")).toBeVisible();
  await expect(frameOf(page).getByRole("heading", { level: 1 })).toHaveText("첫 번째 제목");
  await page.click("#outlineButton");
  await check();
  await page.setInputFiles("#fileInput", { name: "b.docx", mimeType: "", buffer: await makeNoted.docx() });
  await page.click("#notesButton");
  await check();
});

test.describe("phones", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

  test("two fingers zoom the document and the contents close after a choice", async ({ page }) => {
    const pinch = (scroller) => scroller.evaluate(async (element) => {
      const send = (type, apart) => {
        const touches = apart === null ? [] : [-1, 1].map((side, identifier) =>
          new Touch({ identifier, target: element, clientX: 195 + side * apart, clientY: 300 }));
        element.dispatchEvent(new TouchEvent(type, { touches, bubbles: true, cancelable: true }));
      };
      send("touchstart", 40);
      send("touchmove", 60);
      send("touchmove", 80);
      await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
      send("touchend", null);
    });
    const percent = async () => Number.parseInt(await page.locator("#zoomNow").textContent(), 10);
    await open(page, "sample.pdf", makePdf(["One", "Two"]));
    await expect(page.locator(".page canvas").first()).toBeVisible();
    let before = await percent();
    await pinch(page.locator(".scroller"));
    expect(Math.abs(await percent() - before * 2)).toBeLessThanOrEqual(1);

    await page.setInputFiles("#fileInput", { name: "a.docx", mimeType: "", buffer: await makeDocx() });
    await page.click("#outlineButton");
    before = await percent();
    await page.locator("#outline button").first().click();
    await expect(page.locator("#outline")).toBeHidden();
    await pinch(frameOf(page).locator(".scroller"));
    await expect.poll(async () => Math.abs(await percent() - before * 2)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});

/** The text of every SVG picture in the document. */
const drawingsOf = (page) => frameOf(page).locator("body").evaluate(async () => {
  const urls = [...document.images].map((image) => image.src).filter((url) => url.startsWith("blob:"));
  return (await Promise.all(urls.map(async (url) => (await fetch(url)).text()))).join("\n");
});

test.describe("drawings", () => {
  // Only so that the test can read the pictures. It has no effect on the frames in dist/, where the
  // same code is checked by size alone.
  test.use({ bypassCSP: true });
  const readable = () => test.info().project.name === "web";

  test("DOCX: charts and Windows drawings become pictures", async ({ page }) => {
    await open(page, "drawings.docx", await makeDrawingDocx());
    const pictures = frameOf(page).locator("section.docx img");
    await expect(pictures).toHaveCount(3);
    for (const index of [0, 1]) await expect.poll(() => pictures.nth(index).evaluate((image) => image.naturalWidth)).toBeGreaterThan(300);
    if (!readable()) return;
    const drawings = await drawingsOf(page);
    for (const text of ["계절별 &#60;판매&#62;", "여름", "올해", ">Drawn<", ">오름세<", ">y = 4x<", 'stroke="#ab12cd"']) expect(drawings).toContain(text);
  });

  test("PPTX: Windows drawings, also of old embedded objects", async ({ page }) => {
    await open(page, "drawings.pptx", await makePptx(["Opening"], { drawing: true }));
    const pictures = frameOf(page).locator(".page img");
    await expect(pictures).toHaveCount(2);
    for (const picture of await pictures.all()) await expect.poll(() => picture.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
    if (readable()) expect((await drawingsOf(page)).split(">Drawn<")).toHaveLength(3);
  });

  test("PPTX: a chart gets the title and the background that PowerPoint gives it", async ({ page }) => {
    await open(page, "chart.pptx", await makePptx(["Opening"], { chart: true }));
    const chart = frameOf(page).locator(".page canvas").first();
    // The title is the only thing in red.
    await expect.poll(() => chart.evaluate((canvas) => {
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      let count = 0;
      for (let at = 0; at < data.length; at += 4) if (data[at] > 200 && data[at + 1] < 60 && data[at + 2] < 60 && data[at + 3] > 200) count += 1;
      return count;
    })).toBeGreaterThan(50);
    await expect(frameOf(page).locator('.page svg stop[stop-color="#FFFFCC" i]')).not.toHaveCount(0);
  });

  test("ODT: charts are drawn from their numbers", async ({ page }) => {
    await open(page, "chart.odt", await makeOdt({ chart: true }));
    const pictures = frameOf(page).locator("img");
    await expect(pictures).toHaveCount(2);
    await expect.poll(() => pictures.last().evaluate((image) => image.naturalWidth)).toBeGreaterThan(300);
    if (!readable()) return;
    const drawings = await drawingsOf(page);
    for (const text of ["Fruit", "사과", "배", 'fill="#12ab34"', "y = x²", "R² = 1.0000", ">Square<", 'stroke="#ab12cd"', 'stroke="#0fedcb"']) expect(drawings).toContain(text);
  });
});

test("ODT: the first page can have a footer of its own", async ({ page }) => {
  await open(page, "cover.odt", await makeOdt({ cover: true }));
  await expect(frameOf(page).locator("footer")).toHaveText(["Cover", "Page 2 of 2"]);
});

test("ODT: numbers, tables, notes, footers and page breaks", async ({ page }) => {
  await open(page, "sample.odt", await makeOdt());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  const frame = frameOf(page);
  await expect(frame.locator("article > p").first()).toHaveText("1.첫 제목");
  await expect(frame.locator("article > p", { hasText: /^가\)하나$/ })).toBeVisible();
  await expect(frame.locator("article > p", { hasText: /^나\)둘$/ })).toBeVisible();
  await expect(frame.locator('td[colspan="2"]')).toHaveText("합친 칸");
  await expect(frame.locator("footer")).toHaveText(["Page 1 of 2", "Page 2 of 2"]);
  // On the page of its mark, under the text.
  await expect(frame.locator("section.sheet").filter({ has: page.locator("[data-note]") }).locator("aside")).toContainText("각주 내용");
  await expect(frame.locator(".missing")).toHaveCount(1);
  // The text after a right tab ends at the tab stop, 10 cm into the line.
  const end = await frame.locator("article > p", { hasText: "오른쪽" }).evaluate((line) => {
    const range = new Range();
    range.selectNodeContents(line);
    return range.getBoundingClientRect().width / line.getBoundingClientRect().width * 17;
  });
  expect(end).toBeCloseTo(10, 0);

  await page.click("#outlineButton");
  await expect(page.locator("#outline button")).toHaveText(["1.첫 제목"]);
  await page.fill("#findInput", "나누어진 한글 문장");
  await expect(page.locator("#findCount")).toHaveText("1/1");
  await frame.getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/odt");
});

test("ODT: long text is split into pages and protected files are explained", async ({ page }) => {
  await open(page, "long.odt", await makeOdt({ text: 150 }));
  await expect(page.locator("#pageCount")).toHaveText(/\/ [4-6]$/);
  const text = await frameOf(page).locator(".flow-body").evaluate((body) => body.textContent.match(/Paragraph \d+\./g));
  expect(text).toEqual(Array.from({ length: 150 }, (_, index) => `Paragraph ${index + 1}.`));
  await page.setInputFiles("#fileInput", { name: "secret.odt", mimeType: "", buffer: await makeOdt({ encrypted: true }) });
  await expect(page.locator("#problemText")).toContainText("This kind of protection");
});

test("EPUB: chapters keep their own styles and links stay inside the book", async ({ page }) => {
  await open(page, "book.epub", await makeEpub());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  await expect(page.locator("#pageInput")).toHaveAttribute("title", "Current chapter");
  const frame = frameOf(page);
  const style = (selector, name) => frame.locator(selector).first().evaluate((element, key) => getComputedStyle(element)[key], name);
  expect(await style("section:nth-child(1) p", "color")).toBe("rgb(255, 0, 0)");
  expect(await style("section:nth-child(2) p", "color")).toBe("rgb(0, 0, 255)");
  expect(await style("section:nth-child(2) p", "fontSize")).toBe("17px");
  expect(await style("section:nth-child(2) h2", "fontSize")).toBe("40px");
  expect(await frame.locator("img").first().evaluate((image) => image.naturalWidth)).toBe(20);
  await expect(frame.locator("section :is(script, meta, link, [onclick])")).toHaveCount(0);

  const inView = () => frame.locator("h2").evaluate((element) => {
    const { top } = element.getBoundingClientRect();
    return top >= 0 && top < innerHeight;
  });
  expect(await inView()).toBe(false);
  await frame.getByText("다음 장으로").click();
  await expect.poll(inView).toBe(true);
  await expect(page.locator("#pageInput")).toHaveValue("2");
  await page.click("#outlineButton");
  await expect(page.locator("#outline button")).toHaveText(["첫 장", "둘째 장", "작은 제목"]);
  await page.locator("#outline button").first().click();
  await expect.poll(inView).toBe(false);
  await page.locator("#outline button").last().click();
  await expect.poll(inView).toBe(true);
  await page.fill("#findInput", "한글 문장");
  await expect(page.locator("#findCount")).toHaveText(/\/2$/);

  await expect(page.locator("#linkDialog")).toBeHidden();
  await frame.getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/epub");
});

test("EPUB: fonts mixed with the id of the book are used", async ({ page }) => {
  await open(page, "book.epub", await makeEpub({ fonts: true }));
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  expect(await frameOf(page).locator("#stage").evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].map(({ family, status }) => `${family} ${status}`).sort();
  })).toEqual(["One loaded", "Two loaded"]);
  await page.click("#infoButton");
  await expect(page.locator("#infoTitle")).toHaveText("책 제목");
  await expect(page.locator("#infoAuthor")).toBeHidden();
});

test("EPUB: copy-protected books are explained", async ({ page }) => {
  await open(page, "book.epub", await makeEpub({ encrypted: true }));
  await expect(page.locator("#problemText")).toContainText("DRM");
});

test("the document frame cannot reach the app or the network", async ({ page }) => {
  await open(page, "sample.docx", await makeDocx());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  const frame = await (await page.locator(".document-frame").elementHandle()).contentFrame();
  expect(await frame.evaluate(async () => {
    const blocked = async (action) => { try { await action(); return false; } catch { return true; } };
    const script = document.createElement("script");
    script.textContent = "window.injected = true";
    document.body.append(script);
    return {
      origin: self.origin,
      parent: await blocked(() => parent.document.title),
      storage: await blocked(() => localStorage.length),
      network: await blocked(() => fetch("/index.html")),
      script: !window.injected,
    };
  })).toEqual({ origin: "null", parent: true, storage: true, network: true, script: true });
});

test("a frame that stays silent is started again", async ({ page }) => {
  await page.addInitScript(() => {
    if (self !== top) return;
    let first = null;
    addEventListener("message", (event) => {
      first ??= event.source;
      if (event.source === first) event.stopImmediatePropagation();
    }, true);
  });
  await open(page, "sample.docx", await makeDocx());
  await expect(page.locator("#pageCount")).toHaveText("/ 2", { timeout: 15000 });
  await expect(page.locator("iframe")).toHaveCount(1);
});

test("a document opened later is not replaced by an earlier one", async ({ page }) => {
  await open(page, "first.docx", await makeDocx());
  await page.setInputFiles("#fileInput", { name: "second.pdf", mimeType: "", buffer: makePdf(["One", "Two", "Three"]) });
  await expect(page.locator("#pageCount")).toHaveText("/ 3");
  await page.waitForTimeout(1000);
  await expect(page.locator("#fileName")).toHaveText("second.pdf");
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("PPTX: slides, search, previews and presentation", async ({ page }) => {
  await open(page, "sample.pptx", await makePptx(["Opening 발표", "Middle", "Closing 발표"]));
  await expect(page.locator("#pageCount")).toHaveText("/ 3");
  const frame = frameOf(page);
  await expect(frame.locator(".page").first()).toContainText("Opening 발표");

  await page.fill("#findInput", "발표");
  await expect(page.locator("#findCount")).toHaveText("1/2");
  await expect(frame.locator(".match-box.current")).toBeVisible();
  await page.press("#findInput", "Enter");
  await expect(page.locator("#pageInput")).toHaveValue("3");

  await page.click("#pagesButton");
  await expect(frame.locator(".thumb")).toHaveCount(3);
  await frame.locator(".thumb").first().click();
  await expect(page.locator("#pageInput")).toHaveValue("1");

  await page.click("#presentButton");
  await expect(frame.locator(".page.shown")).toContainText("Opening");
  await expect(frame.locator(".page.shown .match-box")).toBeHidden();
  await frame.locator(".scroller").press("ArrowRight");
  await expect(frame.locator(".page.shown")).toContainText("Middle");
  await page.evaluate(() => document.exitFullscreen());
  await expect(frame.locator(".page.shown")).toHaveCount(0);
  await expect(page.locator("#pageInput")).toHaveValue("2");
});

test("ODP: slides, shapes, exact search, links between slides and presentation", async ({ page }) => {
  await open(page, "sample.odp", await makeOdp());
  await expect(page.locator("#pageCount")).toHaveText("/ 3");
  const frame = frameOf(page);
  const slide = (index) => frame.locator(".page").nth(index);
  await expect(slide(0)).toContainText("Opening 발표");
  // The master's page number belongs on the slide, its empty title does not.
  await expect(slide(0)).toContainText("Slide 1");
  await expect(slide(0)).not.toContainText("Click to add");
  expect(await slide(0).locator(".background").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe("rgb(0, 51, 102)");
  // An equation puts the top corner of the triangle a quarter of the way across 4 cm.
  const clip = await slide(0).locator('[style*="clip-path"]').first().evaluate((element) => element.style.clipPath);
  expect(clip).toMatch(/M ?37\.8 0 ?L/);
  // Text that is too tall for its box is made smaller.
  const fits = await slide(1).locator(".shrink").evaluate((box) => box.firstElementChild.getBoundingClientRect().height <= box.getBoundingClientRect().height + 1);
  expect(fits).toBe(true);

  await page.fill("#findInput", "발표");
  await expect(page.locator("#findCount")).toHaveText("1/2");
  await expect.poll(() => highlights(frame.locator("body"))).toBeGreaterThan(0);
  await page.press("#findInput", "Enter");
  await expect(page.locator("#pageInput")).toHaveValue("3");
  await slide(2).getByText("back to start").click();
  await expect(page.locator("#pageInput")).toHaveValue("1");
  await slide(0).getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/odp");
  await page.locator('#linkDialog button[value="cancel"]').click();

  await page.click("#pagesButton");
  await expect(frame.locator(".thumb .odp")).toHaveCount(3);
  await page.click("#presentButton");
  await expect(frame.locator(".page.shown")).toContainText("Opening");
  await frame.locator(".scroller").press("ArrowRight");
  await expect(frame.locator(".page.shown")).toContainText("Line 1");
});

test("ODP: embedded sheets show the part that is seen, and words are bent", async ({ page }) => {
  await open(page, "embedded.odp", await makeOdp({ embedded: true }));
  const slide = frameOf(page).locator(".page").first();
  const sheet = slide.locator(".embedded");
  await expect(sheet.locator("tr")).toHaveText(["Pears31", "Plums42"]);
  await expect(sheet.locator("td p").nth(1)).toHaveCSS("text-align", "right");
  // Seen at twice its size.
  const [row, frame] = await Promise.all([sheet.locator("tr").first(), sheet].map((item) => item.boundingBox()));
  expect(Math.abs(row.height / frame.height - 0.5)).toBeLessThan(0.03);
  await expect(slide.locator(".bent")).toHaveText("Bent words");
  await expect.poll(() => slide.locator("img").evaluate((image) => image.naturalWidth)).toBeGreaterThan(300);
});

test("RTF: text, tables, notes, pages and links", async ({ page }) => {
  await open(page, "sample.rtf", makeRtf());
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  const frame = frameOf(page);
  await expect(frame.locator("article > p").first()).toHaveText("첫 제목");
  await expect(frame.locator("article > p", { hasText: /^1\.One$/ })).toBeVisible();
  await expect(frame.locator("article > p", { hasText: /^2\.Two$/ })).toBeVisible();
  await expect(frame.locator('td[colspan="2"]')).toHaveText("wide");
  await expect(frame.locator('td[rowspan="2"]')).toHaveText("tall");
  await expect(frame.locator("td table td")).toHaveText("inner");
  await expect(frame.locator("footer")).toHaveText(["Page 1 of 2", "Page 2 of 2"]);
  await expect(frame.locator("section.sheet").filter({ has: page.locator("[data-note]") }).locator("aside")).toContainText("the note");
  expect(await frame.locator("img").evaluate((image) => image.naturalWidth)).toBe(1);
  await expect(frame.locator("body")).not.toContainText("hidden");

  await page.click("#outlineButton");
  await expect(page.locator("#outline button")).toHaveText(["첫 제목"]);
  await page.fill("#findInput", "나누어진 한글 문장");
  await expect(page.locator("#findCount")).toHaveText("1/1");
  await frame.getByText("example link").click();
  await expect(page.locator("#linkUrl")).toHaveText("https://example.com/rtf");
});

for (const [format, pageOfNote] of Object.entries({ docx: 2, pptx: 2, odt: 2, odp: 2, rtf: 2, hwp: 1, pdf: 2 })) {
  test(`${format.toUpperCase()}: comments and speaker notes are listed and lead to their page`, async ({ page }) => {
    await open(page, `noted.${format}`, await makeNoted[format]());
    await page.click("#notesButton");
    const comment = page.locator("#notes button", { hasText: "A comment" });
    await expect(comment).toHaveCount(1);
    if (format !== "odp") await expect(comment).toContainText("Ann Bee");
    if (format === "docx") await expect(comment).toContainText("in two lines");
    if (format === "docx" || format === "pptx") await expect(comment).toContainText(/2026.*3:04/);
    await expect(page.locator("#notes button")).toHaveCount(format === "pptx" || format === "odp" ? 2 : 1);
    if (format === "pptx" || format === "odp") await expect(page.locator("#notes button").first()).toHaveText(/slide 2\s*Say hello$/);
    await comment.click();
    await expect(page.locator("#pageInput")).toHaveValue(String(pageOfNote));
    // They are beside the text, not in it.
    if (["docx", "odt", "rtf"].includes(format)) await expect(frameOf(page).locator("body")).not.toContainText("A comment");
    await page.setInputFiles("#fileInput", { name: "a.rtf", mimeType: "", buffer: makeRtf() });
    await expect(page.locator("#outlineButton")).toBeVisible();
    await expect(page.locator("#notesButton")).toBeHidden();
    await expect(page.locator("#notes")).toBeHidden();
  });
}

test("ODT: page colours and lines, fields of forms, hidden sections and rare pictures", async ({ page }) => {
  await open(page, "dressed.odt", await makeDressedOdt());
  const frame = frameOf(page);
  const sheet = frame.locator("section.sheet").last();
  await expect(frame.locator("section.sheet .page-line").first()).toHaveCSS("border-top-color", "rgb(17, 34, 51)");
  await expect(sheet).toHaveCSS("background-color", "rgb(255, 238, 221)");
  await expect(frame.locator(".control")).toHaveText("Written");
  await expect(frame.locator("body")).not.toContainText("Unseen");
  const widths = () => frame.locator("img").evaluateAll((images) => images.map((image) => image.naturalWidth));
  await expect.poll(widths).toEqual([2, 800]);
});

test("PPTX: bent words, tiled shapes and upright words in tables", async ({ page }) => {
  await open(page, "dressed.pptx", await makeDressedPptx());
  const slide = frameOf(page).locator(".page").first();
  await expect(slide.locator(".bent")).toHaveText("Bent words");
  await expect.poll(() => slide.locator("img").first().evaluate((image) => image.naturalWidth)).toBeGreaterThan(300);
  await expect(slide.locator("pattern image")).toHaveAttribute("width", "2");
  await expect(slide.locator("td > div")).toHaveCSS("writing-mode", "vertical-rl");
  const box = await slide.locator("td > div p, td > div > *").first().boundingBox();
  expect(box.height).toBeGreaterThan(box.width);
});

test("RTF: watermarks, shapes with points of their own and places by name", async ({ page }) => {
  await open(page, "shapes.rtf", makeShapesRtf());
  const frame = frameOf(page);
  const shapes = frame.locator(".shape");
  await expect(shapes).toHaveCount(3);
  const places = await shapes.evaluateAll((list) => {
    const sheet = document.querySelector("section.sheet").getBoundingClientRect();
    const scale = sheet.width / 793.7;
    return list.map((shape) => shape.getBoundingClientRect()).map((box) => [box.left - sheet.left, sheet.right - box.right, box.top - sheet.top, sheet.bottom - box.bottom].map((side) => Math.round(side / scale)));
  });
  expect(Math.abs(places[0][0] - places[0][1])).toBeLessThan(2);
  expect(Math.abs(places[0][2] - places[0][3])).toBeLessThan(2);
  expect(places[2][1]).toBe(96);
  await expect.poll(() => shapes.first().locator("img").evaluate((image) => image.naturalWidth)).toBeGreaterThan(100);
  await expect(shapes.nth(1).locator("path")).toHaveAttribute("fill", "rgb(0, 255, 0)");
});

test("the desktop app explains missing files and keeps the document on F5", async ({ page }) => {
  test.skip(test.info().project.name !== "web", "Only the desktop app has these commands");
  const [pdf, slides] = [makePdf(["One", "Two"]), await makePptx(["Opening", "Middle"])];
  await page.addInitScript((files) => {
    window.cleared = 0;
    const answers = {
      startup_document: () => null,
      prepare_update: () => null,
      recent_documents: () => (window.cleared ? [] : ["gone.pdf", "large.pdf", "a.pdf", "b.pptx"].map((name, id) => ({ id, name, folder: "C:\\" }))),
      clear_recent: () => { window.cleared += 1; },
      read_document: ({ id }) => { if (typeof files[id] === "string") throw files[id]; return new Uint8Array(files[id]).buffer; },
    };
    window.__TAURI__ = { core: { invoke: async (name, values) => answers[name](values) } };
  }, ["missing", "tooLarge", [...pdf], [...slides]]);
  const recent = (name) => page.locator("#recentList button", { hasText: name });
  for (const [name, text] of [["gone.pdf", "could not be found"], ["large.pdf", "limit is 200 MB"]]) {
    await page.goto("/");
    await recent(name).click();
    await expect(page.locator("#problemText")).toContainText(text);
    await expect(page.locator("#problemDetails")).toBeHidden();
  }
  await page.goto("/");
  await recent("a.pdf").click();
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  await page.fill("#pageInput", "2");
  await page.press("#pageInput", "Enter");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("officeview.places"))).toContain(",1,");
  for (const key of ["F5", "Control+r"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(300);
    await expect(page.locator("#fileName")).toHaveText("a.pdf");
  }

  await page.goto("/");
  await recent("b.pptx").click();
  await expect(page.locator("#pageCount")).toHaveText("/ 2");
  await frameOf(page).locator(".scroller").press("F5");
  await expect(frameOf(page).locator(".page.shown")).toContainText("Opening");
  await page.evaluate(() => document.exitFullscreen());

  // Dropped files are opened by their place, when they have one.
  for (const [id, name] of [[2, "a.pdf"], [null, "dropped.pdf"]]) {
    await page.goto("/");
    await page.evaluate(({ id, bytes }) => {
      const answer = () => dispatchEvent(new CustomEvent("shelldrop", { detail: id && { id, name: "a.pdf", folder: "" } }));
      Object.defineProperty(window, "chrome", { value: { webview: { postMessageWithAdditionalObjects: answer } } });
      const files = new DataTransfer();
      files.items.add(new File([new Uint8Array(bytes)], "dropped.pdf"));
      document.dispatchEvent(new DragEvent("drop", { dataTransfer: files, cancelable: true }));
    }, { id, bytes: [...pdf] });
    await expect(page.locator("#pageCount")).toHaveText("/ 2");
    await expect(page.locator("#fileName")).toHaveText(name);
  }

  await page.goto("/");
  await page.click("#clearRecentButton");
  await expect(page.locator("#recent")).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("officeview.places"))).toBeNull();
});

test("a page that goes away while it is drawn again is no error", async ({ page }) => {
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(error.message));
  await page.goto("/");
  const drawn = await page.evaluate(async () => {
    const { PagedView } = await import(new URL("paged-view.js", document.querySelector('script[src$="app.js"]').src));
    let count = 0;
    const root = document.createElement("div");
    root.style.cssText = "position:fixed;inset:0";
    document.body.append(root);
    const view = new PagedView(root, {
      pageCount: 1,
      fit: "raster",
      sizeOf: () => ({ width: 100, height: 100 }),
      renderPage() {
        count += 1;
        let stop;
        const ready = count === 1 ? Promise.resolve() : new Promise((_, reject) => { stop = () => reject(new Error("stopped")); });
        return { element: document.createElement("canvas"), ready, dispose: () => stop?.() };
      },
    });
    const until = async (done) => { while (!done()) await new Promise((resolve) => setTimeout(resolve, 10)); };
    await until(() => view.mounted.get(0)?.drawing);
    view.setZoom(2);
    await until(() => count === 2);
    view.unmount(0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    root.remove();
    return count;
  });
  expect(drawn).toBe(2);
});

test("printing draws every page and cleans up", async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => {
      const pages = [...document.querySelectorAll(".print-page")];
      window.printed = pages.filter((item) => item.querySelector("img").naturalWidth > 1000).length;
      window.papers = pages.map((item) => getComputedStyle(item).page);
      window.rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((rule) => rule instanceof CSSPageRule).map((rule) => rule.cssText);
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  await open(page, "sample.pdf", makePdf(["One", "Two", "Three"], { wide: true }));
  await page.click("#printButton");
  await expect.poll(() => page.evaluate(() => window.printed)).toBe(3);
  expect(await page.evaluate(() => window.papers)).toEqual(["sheet-0", "sheet-1", "sheet-0"]);
  expect(await page.evaluate(() => window.rules.find((rule) => rule.includes("sheet-1")))).toContain("1056px 816px");
  await expect(page.locator(".print-root")).toHaveCount(0);
});

test("unsupported and broken files explain themselves", async ({ page }) => {
  await open(page, "notes.pdf", Buffer.from("plain text"));
  await expect(page.locator("#problemText")).toContainText("not a supported document");
  await page.click("#languageButton");
  await expect(page.locator("#problemText")).toContainText("지원하는 문서가 아닙니다");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  await page.reload();
  await expect(page.locator("#openButton")).toHaveText("열기");
  // The web version goes to the page in the other language. A file chosen before that would be lost.
  const moved = test.info().project.name === "dist" ? page.waitForURL(/\d\/$/, { waitUntil: "load" }) : null;
  await page.click("#languageButton");
  await moved;
  await expect(page.locator("#openButton")).toHaveText("Open");
  await page.setInputFiles("#fileInput", { name: "a.hwp", mimeType: "", buffer: Buffer.from("HWP Document File V3.00 \x1a broken") });
  // The HWP engine is large, and here it is loaded for the first time.
  await expect(page.locator("#problemDetails")).toBeVisible({ timeout: 20000 });
  await page.setInputFiles("#fileInput", { name: "c.docx", mimeType: "", buffer: await makeLongDocx(1, 1, 0, { end: "" }) });
  await expect(page.locator("#problemText")).toContainText("The file is damaged");
  await page.setInputFiles("#fileInput", { name: "b.pdf", mimeType: "", buffer: makePdf(["Works"]) });
  await expect(page.locator("#pageCount")).toHaveText("/ 1");
  await expect(page.locator("#problem")).toBeHidden();
});
