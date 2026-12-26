import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { renderAntwort } from "./staging-soll.js";
import { RENDER_LOKAL } from "./staging-zugaenge.js";

export async function mitGestelltemRender(render, arbeit) {
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = async (adresse, anfrage) =>
    String(adresse).startsWith(`${RENDER_LOKAL}/services/`) ? renderAntwort(adresse, render) : echtesFetch(adresse, anfrage);
  try {
    return await arbeit();
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

export const fuehreMitRenderAus = (optionen, render = {}) => mitGestelltemRender({ art: optionen.umgebung.ART, ...render }, () => fuehreStagingLastlaufAus(optionen));
