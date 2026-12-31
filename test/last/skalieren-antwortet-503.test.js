import assert from "node:assert/strict";
import { test } from "node:test";

import { laufeBisZumErgebnis } from "./skalieren-welt.js";

const GRUEN = Object.freeze({ gruen: true, gruende: [] });
const RUECKFRAGE = "/webhooks/elevenlabs/consult";
const BINDUNG = "/webhooks/elevenlabs/init";
const ANRUFSTATUS = "/voice/status";
const AUSGEHEND = 1;

const VOR_DEM_LAUF = [
  { pfad: RUECKFRAGE, antwort: 503, anzahl: 4 },
  { pfad: BINDUNG, antwort: 503, anzahl: 5 },
];
const DREI_MEHR = [
  { pfad: RUECKFRAGE, antwort: 503, anzahl: 6 },
  { pfad: BINDUNG, antwort: 503, anzahl: 5 },
  { pfad: ANRUFSTATUS, antwort: 503, anzahl: 1 },
];

function nennt(seite, name, wert) {
  const zeile = seite.split("\n").find((text) => text.startsWith(`${name}:`));
  assert.ok(zeile, `die Seite des Laufs hat eine Zeile „${name}: …“, war:\n${seite}`);
  assert.match(zeile, new RegExp(`^${name}: ${wert}(?!\\d)`));
}

for (const [fall, istPassiert] of [
  ["in der ersten Stufe", ({ stufen }) => stufen >= 1],
  ["zwischen der letzten Stufe und der Schrumpfphase", ({ auftraege }) => auftraege >= 2],
  ["in der Schrumpfphase", ({ schrumpfphasen }) => schrumpfphasen >= 1],
  ["erst 30 s nach dem Ende der Last, so lange wartet der Ersatz-Server auf eine Antwort,", ({ seitLastendeMs }) => seitLastendeMs >= 30_000],
]) {
  test(`Skalieren: beantwortet Hermes ${fall} drei Aufrufe der Anbieter mit 503, ist der Lauf rot und nennt Zahl und Pfade, ohne die 503 von vorher`, async (t) => {
    const { code, urteil, seite } = await laufeBisZumErgebnis(t, { ersatzStatus: (stand) => ({ fehlerVonHermes: istPassiert(stand) ? DREI_MEHR : VOR_DEM_LAUF }) });
    assert.equal(code, 1, `der Lauf ist rot, war: ${JSON.stringify(urteil)}`);
    assert.equal(urteil.gruende.length, 1, `genau ein Grund, genannt sind: ${urteil.gruende.join(" | ")}`);
    const [grund] = urteil.gruende;
    assert.match(grund, /^503-Antworten an Anbieter: 3(?!\d)/);
    assert.deepEqual([RUECKFRAGE, ANRUFSTATUS, BINDUNG].map((pfad) => grund.includes(pfad)), [true, true, false], `der Grund nennt nur die Pfade mit neuen 503, war: ${grund}`);
    nennt(seite, "503-Antworten an Anbieter", 3);
  });
}

test("Skalieren: hat Hermes den Anbietern nur vor dem Lauf mit 503 geantwortet, ist der Lauf grün und nennt 0", async (t) => {
  const { urteil, seite } = await laufeBisZumErgebnis(t, { ersatzStatus: () => ({ fehlerVonHermes: VOR_DEM_LAUF }) });
  assert.deepEqual(urteil, GRUEN);
  nennt(seite, "503-Antworten an Anbieter", 0);
});

for (const [fall, ersatzStatus] of [
  ["nennt der Ersatz-Server die Fehler von Hermes nicht", () => ({ fehlerVonHermes: undefined })],
  ["startet der Ersatz-Server mitten im Lauf neu und zählt wieder ab null", ({ schrumpfphasen }) => ({ startkennung: schrumpfphasen === 0 ? "erster-start" : "zweiter-start", fehlerVonHermes: [] })],
  ["antwortet der Ersatz-Server ab der Schrumpfphase nicht mehr lesbar", ({ schrumpfphasen }) => (schrumpfphasen === 0 ? {} : Response.json({}, { status: 500 }))],
]) {
  test(`Skalieren: ${fall}, ist der Lauf rot mit „503-Antworten nicht gemessen“`, async (t) => {
    const { code, urteil, seite } = await laufeBisZumErgebnis(t, { ersatzStatus });
    assert.deepEqual(urteil, { gruen: false, gruende: ["503-Antworten nicht gemessen"] });
    assert.equal(code, 1);
    nennt(seite, "503-Antworten an Anbieter", "nicht gemessen");
  });
}

test("Skalieren: antwortet Hermes den Anbietern mit anderen Serverfehlern oder gar nicht, bleibt der Lauf grün und nennt beides getrennt von den 503", async (t) => {
  const vorher = [{ pfad: ANRUFSTATUS, antwort: 502, anzahl: 1 }];
  const nachher = [
    { pfad: ANRUFSTATUS, antwort: 502, anzahl: 3 },
    { pfad: BINDUNG, antwort: 500, anzahl: 2 },
    { pfad: RUECKFRAGE, antwort: "keine", anzahl: 1 },
  ];
  const { urteil, seite } = await laufeBisZumErgebnis(t, { ersatzStatus: ({ stufen }) => ({ fehlerVonHermes: stufen === 0 ? vorher : nachher }) });
  assert.deepEqual(urteil, GRUEN);
  nennt(seite, "503-Antworten an Anbieter", 0);
  nennt(seite, "Andere Serverfehler an Anbieter", 4);
  nennt(seite, "Ausgebliebene Antworten an Anbieter", 1);
});

test("Skalieren: 503-Antworten an Kunden aus beiden Stufen und der Schrumpfphase stehen im Ergebnis, der Lauf bleibt ohne verlorenen Anruf grün", async (t) => {
  const { urteil, seite } = await laufeBisZumErgebnis(t, { k6: () => ({ antworten503: 1 }), beimSchrumpfen: { k6: { antworten503: 3 } } });
  assert.deepEqual(urteil, GRUEN);
  nennt(seite, "503-Antworten an Kunden", 5);
});

for (const [fall, kunde, anzahl] of [
  ["die Anmeldung eines Kunden in beiden Stufen mit 503", { loginStatus: 503 }, 2],
  ["einen Anrufstart mit 503", { startAntwort: "nichtVerfuegbar" }, 1],
  ["einen Anrufstart mit 502", { startAntwort: "gateway" }, 0],
]) {
  test(`Skalieren: beantwortet Hermes ${fall}, zählt der Lasttreiber ${anzahl} 503-Antworten an Kunden`, async (t) => {
    const { seite } = await laufeBisZumErgebnis(t, { faelle: { [AUSGEHEND]: kunde } });
    nennt(seite, "503-Antworten an Kunden", anzahl);
  });
}
