import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { createServer } from "node:net";

const PRODUKTION = "https://app.sundartha.com";
const ANTWORTET_NICHT = "antwortet nicht";
const BLEIBT_STUMM = "bleibt stumm";
const { TEST_PRODUKTION: antwort, TEST_PRODUKTION_ANFRAGEN: anfragenDatei } = process.env;
const echtesFetch = globalThis.fetch;

async function fragtStummenServer(optionen) {
  const stumm = createServer().listen(0, "127.0.0.1");
  await once(stumm, "listening");
  try {
    return await echtesFetch(`http://127.0.0.1:${stumm.address().port}`, optionen);
  } finally {
    stumm.close();
  }
}

globalThis.fetch = async (adresse, optionen) => {
  const { url } = new Request(adresse, optionen);
  if (new URL(url).origin !== PRODUKTION) return echtesFetch(adresse, optionen);
  appendFileSync(anfragenDatei, `${url}\n`);
  if (antwort === ANTWORTET_NICHT) throw new TypeError("fetch failed");
  if (antwort === BLEIBT_STUMM) return fragtStummenServer(optionen);
  const { status, text } = JSON.parse(antwort);
  return new Response(text, { status });
};
