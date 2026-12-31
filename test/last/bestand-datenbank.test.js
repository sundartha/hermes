import assert from "node:assert/strict";
import { test } from "node:test";

import { oeffneBestandDatenbank, zaehleBestand } from "../../scripts/last/bestand-datenbank.mjs";
import { DATENBANK_KENNWORT, UNERREICHBARE_DATENBANK } from "./bestand-adressen.js";
import { befuellteDatenbank, verbunden } from "./bestand-welt.js";

test("Bestand Geheimnis: die Datenbank-Hilfe nennt bei einem Fehler des Treibers nur einen festen Grund", async () => {
  const meldung = await Promise.resolve()
    .then(() => oeffneBestandDatenbank(UNERREICHBARE_DATENBANK))
    .then(
      async (offen) => {
        await offen?.schliessen?.();
        return assert.fail("eine unerreichbare Datenbank laesst sich nicht oeffnen");
      },
      (fehler) => String(fehler?.message ?? fehler),
    );
  assert.match(meldung, /datenbank_nicht_erreichbar|datenbank_fehler/);
  for (const teil of [DATENBANK_KENNWORT, "127.0.0.1"]) assert.ok(!meldung.includes(teil), `${teil} erscheint nicht in der Meldung`);
});

const UNSICHERE_TLS_ANGABEN = [
  ["sslmode=disable", "?sslmode=disable"],
  ["zuerst require, dann disable", "?sslmode=require&sslmode=disable"],
  ["zuerst disable, dann require", "?sslmode=disable&sslmode=require"],
  ["zweimal require", "?sslmode=require&sslmode=require"],
  ["ssl=false neben sslmode=verify-full", "?ssl=false&sslmode=verify-full"],
  ["uselibpqcompat neben sslmode=require", "?uselibpqcompat=true&sslmode=require"],
  ["einem eigenen sslrootcert", "?sslmode=verify-full&sslrootcert=/tmp/fremde-ca.pem"],
  ["einem eigenen sslcert", "?sslmode=verify-full&sslcert=/tmp/fremdes-zertifikat.pem"],
  ["einem eigenen sslkey", "?sslmode=verify-full&sslkey=/tmp/fremder-schluessel.pem"],
];

for (const [name, abfrageteil] of UNSICHERE_TLS_ANGABEN) {
  test(`Bestand Datenbank: eine Adresse mit ${name} wird ohne Verbindungsversuch als datenbank_ohne_tls abgelehnt`, async () => {
    const meldung = await Promise.resolve()
      .then(() => oeffneBestandDatenbank(`${UNERREICHBARE_DATENBANK}${abfrageteil}`))
      .then(
        async (offen) => {
          await offen?.schliessen?.();
          return assert.fail("eine Adresse, die TLS abschwaechen kann, wird nicht geoeffnet");
        },
        (fehler) => String(fehler?.message ?? fehler),
      );
    assert.match(meldung, /datenbank_ohne_tls/, "die Verbindung ohne sicheres TLS wird vor dem Verbindungsversuch abgelehnt");
    for (const teil of [DATENBANK_KENNWORT, "127.0.0.1"]) assert.ok(!meldung.includes(teil), `${teil} erscheint nicht in der Meldung`);
  });
}

test("Bestand Datenbank: eine Adresse mit genau einem sslmode=verify-full wird nicht als unsicher abgelehnt", async () => {
  const meldung = await Promise.resolve()
    .then(() => oeffneBestandDatenbank(`${UNERREICHBARE_DATENBANK}?sslmode=verify-full`))
    .then(
      async (offen) => {
        await offen?.schliessen?.();
        return assert.fail("die Datenbank ist im Test nicht erreichbar");
      },
      (fehler) => String(fehler?.message ?? fehler),
    );
  assert.match(meldung, /datenbank_nicht_erreichbar/, "die Adresse besteht die TLS-Pruefung und scheitert erst an der Verbindung");
});

const DATENBESTAND = [
  { mandant: "bestand-a", konten: ["k6-bestand-0@last.invalid"], anrufe: 3 },
  { mandant: "bestand-b", konten: ["k6-bestand-1@last.invalid"], anrufe: 2 },
  { mandant: "bestand-c", konten: ["k6-bestand-3@last.invalid"], anrufe: 0 },
  { mandant: "c-kunde", konten: ["k6-1800000000000-0-kunde-1@last.invalid"], anrufe: 4 },
  { mandant: "gemischt", konten: ["k6-bestand-10@last.invalid", "fremd@beispiel.invalid"], anrufe: 1 },
  { mandant: "punkt-statt-platzhalter", konten: ["k6-bestand-70@last-invalid"], anrufe: 1 },
  { mandant: "ohne-konto", konten: [], anrufe: 2 },
  { mandant: "fremd-ohne-anruf", konten: ["kunde@beispiel.invalid"], anrufe: 0 },
];

async function mitFrischerVerbindung(db, arbeit) {
  const verbindung = await verbunden(db.adresse);
  try {
    return await arbeit(verbindung);
  } finally {
    await verbindung.end();
  }
}

test("Bestand Datenbank: die Zaehlung unter RLS je Mandant nennt die Testkunden, genau ihre Anrufe und den einen Testkunden ohne Anruf", async (t) => {
  const db = await befuellteDatenbank(t, DATENBESTAND);
  if (!db) return;
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: 3, anrufe: 5, ohneAnruf: 1, bereiche: [{ ab: 0, kunden: 2 }] }, "die Rolle ohne BYPASSRLS sieht die Anrufe nur mit gesetztem Mandanten, fremde Mandanten ohne Anruf zaehlen nicht mit");
});

test("Bestand Datenbank: liegen Nummern verstreut bis 1000, nennt die Zaehlung jeden lueckenlosen Bereich", async (t) => {
  const verstreut = [0, 5, 999, 1000].map((nummer) => ({ mandant: `bestand-${nummer}`, konten: [`k6-bestand-${nummer}@last.invalid`], anrufe: 1 }));
  const db = await befuellteDatenbank(t, verstreut);
  if (!db) return;
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: verstreut.length, anrufe: verstreut.length, ohneAnruf: 0, bereiche: [{ ab: 0, kunden: 1 }, { ab: 5, kunden: 1 }, { ab: 999, kunden: 2 }] });
});

test("Bestand Datenbank: ohne jeden Testkunden zaehlt sie weder Kunden noch Anrufe", async (t) => {
  const db = await befuellteDatenbank(t, [{ mandant: "fremd", konten: ["kunde@beispiel.invalid"], anrufe: 1 }]);
  if (!db) return;
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: 0, anrufe: 0, ohneAnruf: 0, bereiche: [] });
});

test("Bestand Datenbank: auch bei mehreren hundert Testkunden zaehlt jeder ohne Anruf, der erste wie der letzte", async (t) => {
  const anzahl = 401;
  const viele = Array.from({ length: anzahl }, (_, nummer) => ({
    mandant: `bestand-${String(nummer).padStart(3, "0")}`,
    konten: [`k6-bestand-${nummer}@last.invalid`],
    anrufe: nummer === 0 || nummer === anzahl - 1 ? 0 : 1,
  }));
  const db = await befuellteDatenbank(t, viele);
  if (!db) return;
  const zahl = await mitFrischerVerbindung(db, (verbindung) => zaehleBestand(verbindung));
  assert.deepEqual(zahl, { kunden: anzahl, anrufe: anzahl - 2, ohneAnruf: 2, bereiche: [{ ab: 1, kunden: anzahl - 2 }] });
});
