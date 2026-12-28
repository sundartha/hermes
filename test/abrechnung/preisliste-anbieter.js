import { once } from "node:events";
import { Readable } from "node:stream";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";

const HTTP_OK = 200;
const EREIGNIS_AENDERUNG = "aenderung";
const DATEI_PFAD = "/preise/fassung-2026-12-28.csv";

export const PREISLISTE_ERFRAGEN = Object.freeze({ methode: "GET", pfad: "/v2/tariffs" });
export const KOPFZEILE =
  "ISO,Country,Origination Prefixes,Destination Prefixes,Description,Interval 1,Interval N,Rate,Price Per Call,Exact Match\n";
export const DREI_ZEILEN = `${KOPFZEILE}IT,Italy,,393,Italy - Mobile,60,60,0.2501,,NO
IT,Italy,49,393,Italy - Mobile (EEA),60,60,0.0301,,NO
DE,Germany,local,49,Germany,60,60,0.0100,,NO
`;

export const sendeGanz = (inhalt) => (antwort) => {
  antwort.end(inhalt);
};

export const sendeStueckweise = (stuecke) => (antwort) => {
  Readable.from(stuecke).pipe(antwort);
};

export const sendeAnfangUndBrichAb = (anfang) => (antwort) => {
  antwort.write(anfang, () => antwort.destroy());
};

export const sendeAnfangUndBleibHaengen = (anfang) => (antwort) => {
  antwort.write(anfang);
};

async function starteDateiserver(t, sende) {
  const anfragen = [];
  const offen = new Set();
  const server = await starteAttrappe((anfrage, antwort) => {
    anfragen.push({ pfad: anfrage.url, authorization: anfrage.headers.authorization });
    offen.add(antwort);
    antwort.once("close", () => offen.delete(antwort));
    antwort.writeHead(HTTP_OK, { "content-type": "text/csv" });
    server.ereignisse.emit(EREIGNIS_AENDERUNG, "dateiserver");
    return sende(antwort);
  });
  t.after(async () => {
    for (const antwort of offen) antwort.destroy();
    await server.close();
  });
  return {
    link: `${server.url}${DATEI_PFAD}`,
    anfragen,
    async warteAufAnfragen(t, mindestens) {
      while (anfragen.length < mindestens) await once(server.ereignisse, EREIGNIS_AENDERUNG, { signal: t.signal });
    },
  };
}

export async function telnyxNenntPreisliste(t, nachbau, sende) {
  const datei = await starteDateiserver(t, sende);
  await nachbau.bestelle({
    ...PREISLISTE_ERFRAGEN,
    status: HTTP_OK,
    inhalt: JSON.stringify({ data: { global_conversational: { tariff_link: datei.link } } }),
    anzahl: "alle",
  });
  const { TELNYX_API_BASE, TELNYX_API_KEY } = nachbau.umgebungFuerHermes;
  return { nachbau, datei, umgebung: { TELNYX_API_BASE, TELNYX_API_KEY } };
}

export const starteTelnyxMitPreisliste = async (t, sende) => telnyxNenntPreisliste(t, await starteNachbau(t), sende);

export async function anfragenNachDerPreisliste(nachbau) {
  return (await nachbau.anfragen()).filter(({ pfad }) => pfad === PREISLISTE_ERFRAGEN.pfad).length;
}
