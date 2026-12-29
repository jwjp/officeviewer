import { expect, test } from "@playwright/test";
import { makeDocx, makeDrawingDocx, makeHwp, makeOdp, makePdf, makePptx } from "./fixtures.mjs";

const choose = (page, name, buffer) => page.setInputFiles("#fileInput", { name, mimeType: "application/octet-stream", buffer });
const controlled = (page) => page.waitForFunction(() => navigator.serviceWorker.controller);

test("every page opens documents and links to the others", async ({ page }) => {
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") problems.push(message.text()); });
  await page.goto("/");
  const links = await page.locator(".guide nav").first().locator("a").evaluateAll((all) => all.map((link) => link.href));
  expect(links).toHaveLength(8);
  for (const link of links) {
    await page.goto(link);
    await expect(page.locator("h1").first()).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  }
  await page.goto("/ko/hwp/");
  await expect(page.locator(".drop h1")).toHaveText("한글 파일(HWP, HWPX) 열기");
  await expect(page.locator("#chooseButton")).toHaveText("문서 선택");
  await choose(page, "문서.hwp", await makeHwp("안녕하세요"));
  await expect(page.locator(".hwp-text")).toContainText("안녕하세요");
  await choose(page, "chart.docx", await makeDrawingDocx());
  await expect(page.frameLocator(".document-frame").locator("section.docx img")).toHaveCount(3);
  expect(problems).toEqual([]);
});

test("the language button changes the page, or only the texts while a document is open", async ({ page }) => {
  await page.goto("/pptx/");
  await page.click("#languageButton");
  await expect(page).toHaveURL(/\/ko\/pptx\/$/);
  // The first page follows the choice; a link to a page in the other language does not.
  await page.goto("/");
  await expect(page).toHaveURL(/\/ko\/$/);
  await page.goto("/pdf/");
  await expect(page.locator("#chooseButton")).toHaveText("Choose a document");
  await choose(page, "a.pdf", makePdf(["One"]));
  await expect(page.locator("#pageCount")).toHaveText("/ 1");
  await page.click("#languageButton");
  await expect(page.locator("#printButton")).toHaveText("인쇄");
  await expect(page).toHaveURL(/\/pdf\/$/);
  await expect(page.locator("#pageCount")).toHaveText("/ 1");
});

test("documents open without a connection after one visit", async ({ page, context }) => {
  await page.goto("/hwp/");
  await controlled(page);
  // The HWP engine is kept when it is used.
  await choose(page, "a.hwp", await makeHwp("첫 문서"));
  await expect(page.locator(".hwp-text")).toContainText("첫 문서");
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match(new URL("../vendor/rhwp/rhwp_bg.wasm", location))))).toBe(true);

  await context.setOffline(true);
  await page.goto("/ko/docx/");
  await expect(page.locator("#chooseButton")).toHaveText("문서 선택");
  await choose(page, "a.docx", await makeDocx());
  await expect(page.frameLocator(".document-frame").locator("section.docx")).toHaveCount(2);
  for (const [name, buffer, count] of [["a.pdf", makePdf(["One", "Two"]), 2], ["a.pptx", await makePptx(["a"]), 1], ["a.odp", await makeOdp(), 3], ["b.hwp", await makeHwp("둘째 문서"), 1]]) {
    await choose(page, name, buffer);
    await expect(page.locator("#fileName")).toHaveText(name);
    await expect(page.locator("#pageCount")).toHaveText(`/ ${count}`);
  }
});

test("the installed app keeps the engine and opens files from the system", async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => (query.includes("standalone") ? { matches: true } : real(query));
    Object.defineProperty(window, "launchQueue", { value: { setConsumer: (consumer) => { window.launch = consumer; } } });
    localStorage.setItem("officeview.language", "ko");
  });
  await page.goto("/");
  await expect(page.locator("#chooseButton")).toHaveText("문서 선택");
  await expect(page).toHaveURL(/\d\/$/);
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match(new URL("./vendor/rhwp/rhwp_bg.wasm", location)))), { timeout: 30000 }).toBe(true);
  await page.evaluate((bytes) => window.launch({ files: [{ getFile: async () => new File([new Uint8Array(bytes)], "open.pdf") }] }), [...makePdf(["One"])]);
  await expect(page.locator("#fileName")).toHaveText("open.pdf");
});

test("HWP documents can be handed over to the editor on the same site", async ({ page, context }) => {
  // Stands in for Hanpen, which is a project of its own.
  await context.route("**/hwpeditor/**", (route) => route.fulfill({ contentType: "text/html", body: "<script>addEventListener('message', ({ data }) => { document.title = data.type + ' ' + data.name + ' ' + data.bytes.length; }); opener.postMessage({ type: 'hanpen-ready' }, location.origin);</script>" }));
  await page.goto("/ko/hwp/");
  await choose(page, "a.pdf", makePdf(["One"]));
  await expect(page.locator("#pageCount")).toHaveText("/ 1");
  await expect(page.locator("#editButton")).toBeHidden();
  const bytes = await makeHwp("안녕하세요");
  await choose(page, "문서.hwp", bytes);
  await expect(page.locator(".hwp-text")).toContainText("안녕하세요");
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "한펜으로 편집" }).click();
  const editor = await opened;
  await expect(editor).toHaveTitle(`hanpen-open 문서.hwp ${bytes.length}`);
  expect(new URL(editor.url()).pathname).toBe("/hwpeditor/");
});
