import assert from "node:assert/strict";
import { test } from "node:test";

const MOBIL_AUSGEHEND_MIKRO_USD = 40_100;
const FESTNETZ_AUSGEHEND_MIKRO_USD = 23_100;
const EINGEHEND_MIKRO_USD = 18_700;

const ANNAHME = "2026-03-02T10:00:00.000Z";

async function ladeMinutenpreise() {
  const modul = await import("../../src/billing/telnyx-minutenpreise.ts").catch(() => ({}));
  assert.equal(typeof modul.telnyxMinuten, "function", "src/billing/telnyx-minutenpreise.ts exportiert telnyxMinuten(answeredAt, endedAt)");
  assert.equal(typeof modul.minutenpreis, "function", "src/billing/telnyx-minutenpreise.ts exportiert minutenpreis(richtung, nummer)");
  return modul;
}

const MINUTEN = [
  { fall: "1 s angenommen ergibt 1 Minute", answeredAt: ANNAHME, endedAt: "2026-03-02T10:00:01.000Z", minuten: 1 },
  { fall: "60 s ergeben 1 Minute", answeredAt: ANNAHME, endedAt: "2026-03-02T10:01:00.000Z", minuten: 1 },
  { fall: "61 s ergeben 2 Minuten", answeredAt: ANNAHME, endedAt: "2026-03-02T10:01:01.000Z", minuten: 2 },
  { fall: "0 s angenommen ergibt 1 Minute", answeredAt: ANNAHME, endedAt: ANNAHME, minuten: 1 },
  { fall: "120 s ergeben 2 Minuten", answeredAt: ANNAHME, endedAt: "2026-03-02T10:02:00.000Z", minuten: 2 },
  { fall: "nicht angenommen ergibt 0 Minuten", answeredAt: null, endedAt: "2026-03-02T10:01:01.000Z", minuten: 0 },
  { fall: "Ende vor Annahme ist unbrauchbar", answeredAt: ANNAHME, endedAt: "2026-03-02T09:59:30.000Z", minuten: null },
  { fall: "Annahme ohne Datum ist unbrauchbar", answeredAt: "kein Datum", endedAt: "2026-03-02T10:01:01.000Z", minuten: null },
  { fall: "Ende ohne Datum ist unbrauchbar", answeredAt: ANNAHME, endedAt: "kein Datum", minuten: null },
];

test("telnyx-minutenpreise: Minuten im 60/60-Takt aus Annahme und Ende", async () => {
  const { telnyxMinuten } = await ladeMinutenpreise();
  for (const { fall, answeredAt, endedAt, minuten } of MINUTEN) assert.equal(telnyxMinuten(answeredAt, endedAt), minuten, fall);
});

const PREISE = [
  { fall: "ausgehend Mobil +4915", richtung: "outbound", nummer: "+4915112345678", preis: MOBIL_AUSGEHEND_MIKRO_USD },
  { fall: "ausgehend Mobil +4916", richtung: "outbound", nummer: "+4916012345678", preis: MOBIL_AUSGEHEND_MIKRO_USD },
  { fall: "ausgehend Mobil +4917", richtung: "outbound", nummer: "+4917612345678", preis: MOBIL_AUSGEHEND_MIKRO_USD },
  { fall: "ausgehend Festnetz +49 gilt, wenn kein längerer Präfix passt", richtung: "outbound", nummer: "+493012345678", preis: FESTNETZ_AUSGEHEND_MIKRO_USD },
  { fall: "eingehend auf deutsche eigene Nummer", richtung: "inbound", nummer: "+493012345678", preis: EINGEHEND_MIKRO_USD },
  { fall: "eingehend auf deutsche Mobilnummer gilt der Eingangspreis, nicht der ausgehende Mobilpreis", richtung: "inbound", nummer: "+4915112345678", preis: EINGEHEND_MIKRO_USD },
  { fall: "ausgehend USA ohne Eintrag", richtung: "outbound", nummer: "+14155550100", preis: null },
  { fall: "ausgehend Frankreich ohne Eintrag", richtung: "outbound", nummer: "+33612345678", preis: null },
  { fall: "ausgehend Großbritannien ohne Eintrag", richtung: "outbound", nummer: "+447700900123", preis: null },
  { fall: "eingehend USA ohne Eintrag", richtung: "inbound", nummer: "+14155550100", preis: null },
  { fall: "ausgehend ohne Zielnummer", richtung: "outbound", nummer: null, preis: null },
  { fall: "eingehend ohne eigene Nummer", richtung: "inbound", nummer: null, preis: null },
];

test("telnyx-minutenpreise: längster passender Präfix je Richtung, unbekanntes Ziel ohne Preis", async () => {
  const { minutenpreis } = await ladeMinutenpreise();
  for (const { fall, richtung, nummer, preis } of PREISE) assert.equal(minutenpreis(richtung, nummer), preis, fall);
});

test("telnyx-minutenpreise: die bepreisten Ziele decken genau die Anrufe ab, für die es einen Minutenpreis gibt", async () => {
  const { bepreisteZiele } = await ladeMinutenpreise();
  assert.equal(typeof bepreisteZiele, "function", "src/billing/telnyx-minutenpreise.ts exportiert bepreisteZiele()");
  const ziele = bepreisteZiele();
  for (const { fall, richtung, nummer, preis } of PREISE) {
    const abgedeckt = ziele.some((ziel) => ziel.richtung === richtung && nummer !== null && nummer.startsWith(ziel.praefix));
    assert.equal(abgedeckt, preis !== null, fall);
  }
});
