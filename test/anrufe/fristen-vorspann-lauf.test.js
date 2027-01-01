import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFristenLauf, starteFristenTakt } from "../../src/anrufe/eingang.ts";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";

const TAKT_MS = 15000;
const LIMIT = 5;
const ANRUF = "call_vorspann_takt";
const MANDANT = "tenant_vorspann_takt";
const FAELLIGE_FRIST = Object.freeze({ callId: ANRUF, tenantId: MANDANT, frist: "elBein", faelligAt: "x", versuche: 1 });

function makeBetrieb() {
  const betrieb = { behandelt: [], geleert: [], behandelnScheitert: false, leerenScheitert: false };
  const store = {
    faelligeFristen: async ({ art }) => (art === "vorspann" && betrieb.geleert.length === 0 ? [FAELLIGE_FRIST] : []),
    attachActiveCall: async () => null,
    leseCallUngebunden: async () => null,
    leereVorspannFrist: async (frist) => {
      if (betrieb.leerenScheitert) throw new Error("schreiben verweigert");
      betrieb.geleert.push(frist);
    },
  };
  const vorspann = {
    bei: async (treffer) => {
      if (betrieb.behandelnScheitert) throw new Error("behandeln verweigert");
      betrieb.behandelt.push(treffer);
    },
  };
  return { betrieb, lauf: makeFristenLauf({ store, beende: async () => {}, limitJeMandant: LIMIT, leaseMs: TAKT_MS, vorspann }) };
}

const GELEERT = { callId: ANRUF, tenantId: MANDANT, frist: "elBein" };

test("Vorspann-Lauf: eine faellige Frist wird behandelt und danach geleert", async () => {
  const { betrieb, lauf } = makeBetrieb();
  await lauf.vorspannTakt();
  assert.deepEqual(betrieb.behandelt, [FAELLIGE_FRIST]);
  assert.deepEqual(betrieb.geleert, [GELEERT]);
});

test("Vorspann-Lauf: scheitert das Behandeln, bleibt die Frist stehen, und der naechste Takt erledigt sie", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  betrieb.behandelnScheitert = true;
  await lauf.vorspannTakt();
  assert.deepEqual(betrieb.geleert, []);

  betrieb.behandelnScheitert = false;
  await lauf.vorspannTakt();
  assert.deepEqual(betrieb.behandelt, [FAELLIGE_FRIST]);
  assert.deepEqual(betrieb.geleert, [GELEERT]);
});

test("Vorspann-Lauf: scheitert nur das Leeren der Frist, bricht der Takt nicht ab, und der naechste leert sie", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  betrieb.leerenScheitert = true;
  await lauf.vorspannTakt();
  assert.deepEqual(betrieb.behandelt, [FAELLIGE_FRIST]);

  betrieb.leerenScheitert = false;
  await lauf.vorspannTakt();
  assert.deepEqual(betrieb.geleert, [GELEERT]);
});

function taktgeber(abhaengigkeiten) {
  let aufgabe;
  const uhr = { setzeTakt: (rueckruf) => ((aufgabe = rueckruf), { unref: () => {} }), loescheTakt: () => {} };
  const erledigt = { abgefragt: [], umgeleitet: [], behandelt: [] };
  const store = {
    faelligeFristen: async ({ art }) => {
      if (art === "hoechstdauer") throw new Error("db nicht erreichbar");
      return ["abfrage", "uebergabe", "vorspann"].includes(art) ? [FAELLIGE_FRIST] : [];
    },
    attachActiveCall: async () => null,
    leseCallUngebunden: async () => null,
    setzeUebergabeFrist: async () => {},
    leereVorspannFrist: async () => {},
  };
  starteFristenTakt({
    store,
    beende: async () => {},
    limitJeMandant: LIMIT,
    leaseMs: TAKT_MS,
    taktMs: TAKT_MS,
    uhr,
    abfrage: { pollen: async (callId) => erledigt.abgefragt.push(callId) },
    uebergabe: { umleiten: async (callId) => erledigt.umgeleitet.push(callId) },
    vorspann: { bei: async ({ callId }) => erledigt.behandelt.push(callId) },
    ...abhaengigkeiten,
  });
  const takt = async () => {
    aufgabe();
    await offeneArbeitAbwarten();
  };
  return { takt, erledigt };
}

test("Fristentakt: sind die Hoechstdauer-Fristen nicht lesbar, laufen Abfrage, Uebergabe und Vorspann im selben Takt trotzdem", async (t) => {
  t.mock.method(console, "error", () => {});
  const { takt, erledigt } = taktgeber();
  await takt();
  assert.deepEqual(erledigt, { abgefragt: [ANRUF], umgeleitet: [ANRUF], behandelt: [ANRUF] });
});

test("Fristentakt: bricht die Hoechstdauer-Runde mit einem Fehler ab, laeuft der Vorspann im selben Takt trotzdem, und der naechste Takt laeuft wieder", async (t) => {
  t.mock.method(console, "error", () => {});
  const abgelaufeneHier = () => {
    throw new Error("hier kaputt");
  };
  const { takt, erledigt } = taktgeber({ abgelaufeneHier });
  await takt();
  await takt();
  assert.deepEqual(erledigt.behandelt, [ANRUF, ANRUF], "ab dem zweiten Lesefehler bricht die Hoechstdauer-Runde ab");
  await takt();
  assert.deepEqual(erledigt.behandelt, [ANRUF, ANRUF, ANRUF]);
});
