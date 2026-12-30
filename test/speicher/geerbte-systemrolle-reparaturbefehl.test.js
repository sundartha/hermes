import assert from "node:assert/strict";
import { test } from "node:test";

import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { anmeldungMitSystemrolle, fuehreAlsVerwalterAus, legeErbendeRolleAn, vererbeAlsVerwalter, vererbeSelbst } from "../gemeinsam/geerbte-systemrolle.js";
import { genannteReparaturBefehle, reparaturBefehl } from "../gemeinsam/system-leser.js";
import { makePgStore } from "../pg-helpers.js";

const runnerFuer = (adresse) => ({
  withClient: (arbeit) =>
    mitVerbindung(adresse, (verbindung) =>
      arbeit({ query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) }),
    ),
});

const oeffneSpeicher = ({ adresse }) => makePgStore(runnerFuer(adresse)).init();

const start = (lage) =>
  oeffneSpeicher(lage).then(
    () => "Hermes darf starten",
    (fehler) => fehler.message,
  );

async function nachGelungenemStart(t) {
  const lage = await anmeldungMitSystemrolle(t);
  if (lage) await oeffneSpeicher(lage);
  return lage;
}

const FAELLE = [
  {
    fall: "Hat die Anmeldung von Hermes sich die Vererbung selbst vergeben, nennt der Befehl sie als Mitglied und als Vergebende",
    vererbe: async (t, lage) => {
      await vererbeSelbst(lage);
      return { mitglied: lage.anmeldung, vergebender: lage.anmeldung };
    },
  },
  {
    fall: "Hat ein Verwalter der Anmeldung von Hermes die Vererbung vergeben, nennt der Befehl den Verwalter als Vergebenden",
    vererbe: async (t, lage) => {
      await vererbeAlsVerwalter(lage);
      return { mitglied: lage.anmeldung, vergebender: lage.verwalter };
    },
  },
  {
    fall: "Erbt Hermes über eine Zwischenrolle mit Großbuchstaben im Namen, nennt der Befehl die Zwischenrolle in Anführungszeichen",
    vererbe: async (t, lage) => ({
      mitglied: await legeErbendeRolleAn(t, lage, { anmeldungErbtSie: true }),
      vergebender: lage.verwalter,
    }),
  },
  {
    fall: "Erbt neben der Anmeldung eine Rolle, von der Hermes nichts erbt, nennt die Meldung nur den Eintrag der Anmeldung",
    vererbe: async (t, lage) => {
      await legeErbendeRolleAn(t, lage, { anmeldungErbtSie: false });
      await vererbeSelbst(lage);
      return { mitglied: lage.anmeldung, vergebender: lage.anmeldung };
    },
  },
];

for (const { fall, vererbe } of FAELLE) {
  test(`${fall}, und danach darf Hermes starten`, async (t) => {
    const lage = await nachGelungenemStart(t);
    if (!lage) return;
    const eintrag = await vererbe(t, lage);

    const meldung = await start(lage);

    const befehle = genannteReparaturBefehle(meldung);
    assert.deepEqual(befehle, [reparaturBefehl(eintrag)], `die Meldung nennt genau diesen Befehl, war:\n${meldung}`);
    await fuehreAlsVerwalterAus(befehle);
    assert.equal(await start(lage), "Hermes darf starten");
  });
}

test("Erbt nur eine Rolle, von der Hermes nichts erbt, darf Hermes starten", async (t) => {
  const lage = await nachGelungenemStart(t);
  if (!lage) return;
  await legeErbendeRolleAn(t, lage, { anmeldungErbtSie: false });

  assert.equal(await start(lage), "Hermes darf starten");
});
