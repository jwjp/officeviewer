// Asks for the password of a protected document and gives back the document inside.

function attempt(bytes, kind, password) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../vendor/unlock.js", import.meta.url));
    const end = (settle, value) => {
      worker.terminate();
      settle(value);
    };
    worker.addEventListener("message", ({ data }) => {
      if (data.bytes) end(resolve, data.bytes);
      else end(reject, Object.assign(new Error(data.message), { code: data.code }));
    });
    worker.addEventListener("error", (event) => end(reject, new Error(event.message || "The document could not be unlocked")));
    worker.postMessage({ bytes, kind, password });
  });
}

// Office opens files with this password without asking. Trying one first also tells whether the
// kind of protection is known, before anybody types a password for nothing.
const FIRST = { office: "VelvetSweatshop", odf: "" };

/** `ask` gets whether the last password was wrong, and gives the next one, or null to stop. */
export async function unlock(bytes, kind, ask) {
  let password = FIRST[kind];
  for (let tries = 0; ; tries += 1) {
    if (tries) password = await ask(tries > 1);
    if (password === null) throw Object.assign(new Error("cancelled"), { code: "cancelled" });
    try {
      return await attempt(bytes, kind, password);
    } catch (error) {
      if (error.code === "unsupported") throw Object.assign(error, { key: "encryptedOffice" });
      if (error.code !== "wrong") throw error;
    }
  }
}
