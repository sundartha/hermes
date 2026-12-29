import { once } from "node:events";
import { Readable } from "node:stream";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";

const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const EREIGNIS_AENDERUNG = "aenderung";
const DATEI_PFAD = "/preise/fassung-2026-12-28.csv";

export const PREISLISTE_ERFRAGEN = Object.freeze({ methode: "GET", pfad: "/v2/tariffs" });
export const KOPFZEILE =
  "ISO,Country,Origination Prefixes,Destination Prefixes,Description,Interval 1,Interval N,Rate,Price Per Call,Exact Match\n";
export const DREI_ZEILEN = `${KOPFZEILE}IT,Italy,,393,Italy - Mobile,60,60,0.2501,,NO
IT,Italy,49,393,Italy - Mobile (EEA),60,60,0.0301,,NO
DE,Germany,local,49,Germany,60,60,0.0100,,NO
`;

export const ZWEI_FASSUNGEN = Object.freeze({
  alt: `${KOPFZEILE}IT,Italy,,39,Italy,60,60,0.2501,,NO\nFR,France,,33,France,60,60,0.1000,,NO\n`,
  neu: `${KOPFZEILE}IT,Italy,,39,Italy,60,60,0.2600,,NO\nDE,Germany,,49,Germany,60,60,0.0400,,NO\n`,
});
export const PREISE_ALT = Object.freeze({ italien: 250_100, frankreich: 100_000, deutschland: null });
export const PREISE_NEU = Object.freeze({ italien: 260_000, frankreich: null, deutschland: 40_000 });

export async function preiseAusDenUsa(preisJeMinute) {
  const von = "+14155550100";
  return {
    italien: await preisJeMinute({ von, nach: "+393331234567" }),
    frankreich: await preisJeMinute({ von, nach: "+33612345678" }),
    deutschland: await preisJeMinute({ von, nach: "+4915112345678" }),
  };
}

export const sendeGanz = (inhalt) => (antwort) => {
  antwort.end(inhalt);
};

export const sendeNichtGefunden = (antwort) => {
  antwort.writeHead(HTTP_NICHT_GEFUNDEN).end();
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

export const sendeNacheinander = (...antwortweisen) => {
  const uebrig = [...antwortweisen];
  return (antwort) => uebrig.shift()(antwort);
};

async function starteDateiserver(t, sende) {
  const anfragen = [];
  const offen = new Set();
  const server = await starteAttrappe((anfrage, antwort) => {
    anfragen.push({ pfad: anfrage.url, authorization: anfrage.headers.authorization });
    offen.add(antwort);
    antwort.once("close", () => offen.delete(antwort));
    antwort.setHeader("content-type", "text/csv");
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
  const bestellung = await nachbau.bestelle({
    ...PREISLISTE_ERFRAGEN,
    status: HTTP_OK,
    inhalt: JSON.stringify({ data: { global_conversational: { tariff_link: datei.link } } }),
    anzahl: "alle",
  });
  const { TELNYX_API_BASE, TELNYX_API_KEY } = nachbau.umgebungFuerHermes;
  const zurueckziehen = () => nachbau.nimmZurueck(bestellung);
  return {
    nachbau,
    datei,
    zurueckziehen,
    umgebung: { TELNYX_API_BASE, TELNYX_API_KEY },
    async nenneNeueFassung(sendeNeue) {
      await zurueckziehen();
      return telnyxNenntPreisliste(t, nachbau, sendeNeue);
    },
  };
}

export const starteTelnyxMitPreisliste = async (t, sende) => telnyxNenntPreisliste(t, await starteNachbau(t), sende);

export async function anfragenNachDerPreisliste(nachbau) {
  return (await nachbau.anfragen()).filter(({ pfad }) => pfad === PREISLISTE_ERFRAGEN.pfad).length;
}
