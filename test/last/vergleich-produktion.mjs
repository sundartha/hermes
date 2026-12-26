import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { createServer } from "node:net";

const PRODUKTION = "https://app.sundartha.com";
const ANTWORTET_NICHT = "antwortet nicht";
const BLEIBT_STUMM = "bleibt stumm";
const { TEST_PRODUKTION: antwort, TEST_PRODUKTION_ANFRAGEN: anfragenDatei } = process.env;
const echtesFetch = globalThis.fetch;

async function bleibtStumm(signal) {
  const offen = createServer().listen(0, "127.0.0.1");
  if (!signal.aborted) await once(signal, "abort");
  offen.close();
  throw signal.reason;
}

globalThis.fetch = async (adresse, optionen) => {
  const { url, signal } = new Request(adresse, optionen);
  if (new URL(url).origin !== PRODUKTION) return echtesFetch(adresse, optionen);
  appendFileSync(anfragenDatei, `${url}\n`);
  if (antwort === ANTWORTET_NICHT) throw new TypeError("fetch failed");
  if (antwort === BLEIBT_STUMM) return bleibtStumm(signal);
  const { status, text } = JSON.parse(antwort);
  return new Response(text, { status });
};
