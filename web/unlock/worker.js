// Takes the protection off a document away from the page, which stays usable meanwhile.
// scripts/build-vendor.mjs bundles this file.
import { unlockOdf } from "./odf.js";
import { unlockOffice } from "./office.js";

self.addEventListener("message", async ({ data: { bytes, kind, password } }) => {
  try {
    const out = await (kind === "odf" ? unlockOdf : unlockOffice)(bytes, password);
    self.postMessage({ bytes: out }, [out.buffer]);
  } catch (error) {
    self.postMessage({ code: error.code, message: String(error?.message ?? error) });
  }
});
