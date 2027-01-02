import assert from "node:assert/strict";
import { test } from "node:test";

import { starteLebenszeichen } from "../../src/betrieb/eingang.ts";
import { config } from "../../src/config.ts";
import { createPortalRunner } from "../../src/kundenkonto/eingang.ts";
import { createPgPoolRunner } from "../../src/store/eingang.ts";
import { adresseOderUeberspringen } from "../gemeinsam/postgres-datenbank.js";
import { metrikenVon } from "../gemeinsam/otlp-empfaenger.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { starteExport, zahl } from "../gemeinsam/tageszahlen-export.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makeConfigOverrides } from "../helpers.js";

const ZEITGRENZE = { timeout: 120_000 };
const DIVISION_DURCH_NULL = "22012";
const HERZSCHLAG = { herzschlagUrl: "https://herzschlag.example.invalid", herzschlagTaktMs: 30_000, herzschlagVerzugGrenzeMs: 60_000, herzschlagFristMs: 10_000 };

const { withConfig } = makeConfigOverrides(config);

function gezaehlteAnweisungen(export_) {
  const punkte = metrikenVon(export_).filter(({ name }) => name === "hermes.db.statements").flatMap(({ sum }) => sum.dataPoints);
  return punkte.reduce((summe, punkt) => summe + zahl(punkt), 0);
}

async function zunahmeDurch(t, arbeit) {
  const naechsterExport = await starteExport(t, {});
  const vorher = gezaehlteAnweisungen(await naechsterExport());
  await arbeit();
  return gezaehlteAnweisungen(await naechsterExport()) - vorher;
}

for (const { was, anzahl, arbeit } of [
  { was: "eine Anweisung", anzahl: 1, arbeit: (client) => client.query("SELECT 1") },
  {
    was: "eine Transaktion aus BEGIN, einer Anweisung und COMMIT",
    anzahl: 3,
    arbeit: async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT 1");
      await client.query("COMMIT");
    },
  },
  {
    was: "eine Anweisung, die an der Division durch 0 scheitert,",
    anzahl: 1,
    arbeit: (client) => assert.rejects(client.query("SELECT 1/0"), { code: DIVISION_DURCH_NULL }),
  },
]) {
  test(`Schickt Hermes ${was} an die Datenbank, steigt der Zähler der Datenbankanweisungen im nächsten Export um ${anzahl}`, ZEITGRENZE, async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const { runner, close } = await createPgPoolRunner(db.adresse);
    try {
      assert.equal(await zunahmeDurch(t, () => runner.withClient(arbeit)), anzahl, "gezählte Anweisungen");
    } finally {
      await close();
    }
  });
}

test("Eine Anweisung des Kundenportals zählt als eine Datenbankanweisung", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const portal = await withConfig("databaseUrl", db.adresse, () => createPortalRunner());
  try {
    assert.equal(await zunahmeDurch(t, () => portal.withClient((client) => client.query("SELECT 1"))), 1, "gezählte Anweisungen");
  } finally {
    await portal._pool.end();
  }
});

test("Ein Auftrag, den Hermes in eine bestehende Warteschlange legt, zählt als eine Datenbankanweisung", ZEITGRENZE, async (t) => {
  if (!adresseOderUeberspringen(t)) return;
  const { queue } = await pgBossUmgebung(t, { clock: neueUhr() });
  const lege = (idempotencyKey) => queue.enqueue({ kind: "provision_number", payload: {}, idempotencyKey });
  await lege("legt die Warteschlange an");

  assert.equal(await zunahmeDurch(t, () => lege("wird gezählt")), 1, "gezählte Anweisungen");
});

test("Die Datenbankprüfung des Lebenszeichens zählt als eine Datenbankanweisung", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const herzschlaege = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 200 }));
  const takte = new Map();
  const zeit = { jetzt: () => 0, planeTakt: (aufgabe, abstandMs) => takte.set(abstandMs, aufgabe) };
  starteLebenszeichen(HERZSCHLAG, pgSpeicherKonfiguration(db.adresse), zeit);

  const zunahme = await zunahmeDurch(t, takte.get(HERZSCHLAG.herzschlagTaktMs));

  assert.equal(herzschlaege.mock.callCount(), 1, "gemeldete Herzschläge nach gelungener Prüfung");
  assert.equal(zunahme, 1, "gezählte Anweisungen");
});
