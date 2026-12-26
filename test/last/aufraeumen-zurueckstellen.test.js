import assert from "node:assert/strict";
import { test } from "node:test";

import {
  anrufVon,
  AUSGEHEND,
  einzigerGrund,
  laufeAufraeumen,
  nenntGenauDieAnrufe,
  urteilVon,
} from "./aufraeumen-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { echterErsatzNachLetztemLauf, K6_GESTARTET, starteLauf } from "./staging-welt.js";

const HTTP_SERVERFEHLER = 500;
const FEHLERQUOTE = 5;
const HAENGENDER_ANRUF = Object.freeze({ anrufe: { [AUSGEHEND]: { status: "active" } } });

test("Lastlauf aufraeumen: ist er rot, steht die Fehlerquote danach trotzdem wieder auf 0", async (t) => {
  const lauf = await laufeAufraeumen(t, HAENGENDER_ANRUF);
  if (!lauf) return;
  einzigerGrund(lauf);
  assert.equal(lauf.fehlerquoteDanach, 0);
});

const FALSCHE_DAUER_MS = 2000;
const ABBRUECHE = [
  ["k6 abbricht", {}, new RegExp(K6_GESTARTET.message)],
  [
    "sich der Bestand nicht zaehlen laesst",
    { datenbank: { zaehlung: () => Promise.reject(new Error("getrennt")) } },
    /datenbank/,
  ],
];

for (const [name, fall, grund] of ABBRUECHE) {
  test(`Lastlauf aufraeumen: der echte Ersatz-Server steht wieder auf Fehlerquote 0, auch wenn ${name}`, async (t) => {
    const ersatz = await echterErsatzNachLetztemLauf(t);
    const gesetzt = [];
    const abfrage = async (adresse, optionen) => {
      const antwort = await ersatz.abfrage(adresse, optionen);
      gesetzt.push((await ersatz.werte()).fehlerquote);
      return antwort;
    };
    const { meldung } = await starteLauf(t, { art: "aufraeumen", ersatz: abfrage, ...fall });
    assert.match(meldung, grund);
    assert.ok(gesetzt.includes(FEHLERQUOTE), "der Lauf hatte die Fehlerquote schon auf 5 gesetzt");
    assert.equal((await ersatz.werte()).fehlerquote, 0);
  });
}

test("Lastlauf aufraeumen: bestaetigt der Ersatz-Server die Gespraechsdauer nicht, steht seine Fehlerquote nach dem Abbruch trotzdem auf 0", async (t) => {
  const ersatz = baueErsatz({
    status: (stand) => Response.json({ ...stand, gespraechMs: FALSCHE_DAUER_MS }),
  });
  const { meldung, k6 } = await starteLauf(t, { art: "aufraeumen", ersatz: ersatz.abfrage });
  assert.match(meldung, /ersatz_einstellungen_nicht_bestaetigt/);
  assert.deepEqual(k6, []);
  assert.ok(ersatz.aufrufe.length > 0);
  assert.equal(ersatz.werte().fehlerquote, 0);
});

const setztFehlerquoteZurueck = ({ body }) => JSON.parse(body ?? "{}").fehlerquote === 0;

function ersatzOhneZuruecksetzen(stoerung) {
  const ersatz = baueErsatz();
  return {
    ...ersatz,
    abfrage: (adresse, optionen = {}) =>
      setztFehlerquoteZurueck(optionen) ? stoerung(ersatz) : ersatz.abfrage(adresse, optionen),
  };
}

const ZURUECKSTELLEN_SCHEITERT = [
  ["mit 500 abgelehnt wird", async () => new Response("{}", { status: HTTP_SERVERFEHLER })],
  ["den Ersatz-Server nicht erreicht", () => Promise.reject(new TypeError("fetch failed"))],
  ["mit 200 beantwortet wird, aber nicht wirkt", async (ersatz) => Response.json(ersatz.werte())],
];

for (const [name, stoerung] of ZURUECKSTELLEN_SCHEITERT) {
  test(`Lastlauf aufraeumen: ist alles beendet, aber das Zurueckstellen der Fehlerquote ${name}, ist er rot und sagt das`, async (t) => {
    const lauf = await laufeAufraeumen(t, { ersatz: ersatzOhneZuruecksetzen(stoerung) });
    if (!lauf) return;
    assert.match(einzigerGrund(lauf), /fehlerquote/i);
  });
}

test("Lastlauf aufraeumen: scheitert das Zurueckstellen nach einem haengenden Anruf, nennt das Urteil beides", async (t) => {
  const [, [, stoerung]] = ZURUECKSTELLEN_SCHEITERT;
  const lauf = await laufeAufraeumen(t, {
    ...HAENGENDER_ANRUF,
    ersatz: ersatzOhneZuruecksetzen(stoerung),
  });
  if (!lauf) return;
  const { gruen, gruende } = urteilVon(lauf);
  assert.equal(gruen, false);
  nenntGenauDieAnrufe(gruende.find((grund) => grund.includes(anrufVon(AUSGEHEND))) ?? "", [
    anrufVon(AUSGEHEND),
  ]);
  assert.ok(
    gruende.some((grund) => /fehlerquote/i.test(grund)),
    gruende.join(" | "),
  );
});

test("Lastlauf aufraeumen: scheitert das Zurueckstellen nach einem Abbruch von k6, nennt die Meldung beides", async (t) => {
  const [[, stoerung]] = ZURUECKSTELLEN_SCHEITERT;
  const lauf = await laufeAufraeumen(t, {
    k6Fehler: new Error("k6 endete mit 107"),
    ersatz: ersatzOhneZuruecksetzen(stoerung),
  });
  if (!lauf) return;
  const meldung = lauf.abbruch ?? urteilVon(lauf).gruende.join(" | ");
  assert.match(meldung, /k6 endete mit 107/);
  assert.match(meldung, /fehlerquote/i);
});
