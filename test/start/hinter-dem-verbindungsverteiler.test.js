import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufAnBis, mitHermesAufPostgres, rufeAnMit, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { starteDatenbankRelais } from "../anrufe/datenbank-relais.js";
import { starteLebenszeichen } from "../../src/betrieb/eingang.ts";
import { config } from "../../src/config.ts";
import { createPortalRunner } from "../../src/kundenkonto/eingang.ts";
import { createQueue } from "../../src/nummern/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { zustandInPgBoss } from "../gemeinsam/auftrag-ausgang.js";
import { pgSpeicherKonfiguration, verteilerOderUeberspringen } from "../gemeinsam/pg-start-umgebung.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const HTTP_OK = 200;
const PORT_OHNE_LAUSCHER = "postgres://hermes@127.0.0.1:2/hermes";
const ZIEL = "+4915112345678";
const HERZSCHLAG = Object.freeze({
  herzschlagUrl: "https://herzschlag.example.invalid",
  herzschlagTaktMs: 30_000,
  herzschlagVerzugGrenzeMs: 60_000,
  herzschlagFristMs: 10_000,
});
const SPEICHER_VORHER = { ...config.store };

async function verteilerMitZaehler(t) {
  const adresse = verteilerOderUeberspringen(t);
  if (!adresse) return null;
  const relais = await starteDatenbankRelais(adresse);
  t.after(() => relais.schliessen());
  return relais;
}

function hermesKonfigurieren(t, { databaseUrl, poolerUrl }) {
  t.after(() => Object.assign(config.store, SPEICHER_VORHER));
  Object.assign(config.store, { ...pgSpeicherKonfiguration(databaseUrl), poolerUrl, queueBackend: "pgboss" });
}

async function mitWarteschlange(arbeit) {
  const queue = createQueue();
  try {
    return await arbeit(queue);
  } finally {
    await queue.stop();
  }
}

async function mitPortal(arbeit) {
  const portal = await createPortalRunner();
  try {
    return await portal.withClient(arbeit);
  } finally {
    await portal._pool.end();
  }
}

test("Starten drei Server gleichzeitig hinter dem Verbindungsverteiler auf einer leeren Datenbank, werden alle gesund, und jede Migration läuft genau einmal", ZEITGRENZE, async (t) => {
  const verteiler = await verteilerMitZaehler(t);
  if (!verteiler) return;
  const db = await echteDatenbankMitRolle(t);
  const umgebung = { DATABASE_POOLER_URL: verteiler.adresse, QUEUE_BACKEND: "pgboss" };

  const server = await Promise.all([1, 2, 3].map(() => starteHermesAufEchtemPostgres(db.adresse, umgebung)));
  t.after(() => Promise.all(server.map((einer) => einer.stop())));

  const antworten = await Promise.all(server.map(({ localUrl }) => abrufMitFrist(`${localUrl}/healthz`)));
  assert.deepEqual(antworten.map(({ status }) => status), [HTTP_OK, HTTP_OK, HTTP_OK]);
  const { rows } = await mitVerbindung(db.adresse, (verbindung) =>
    verbindung.query("SELECT count(*)::int AS laeufe FROM schema_migrations WHERE version = 1"),
  );
  assert.deepEqual(rows, [{ laeufe: 1 }]);
  assert.ok(verteiler.angenommen() >= server.length, `Verbindungen über den Verteiler: ${verteiler.angenommen()}, erwartet mindestens eine je Server`);
});

test("Startet ein Kunde hinter dem Verbindungsverteiler einen Anruf, wählt Hermes, und der Anruf ist gespeichert", ZEITGRENZE, async (t) => {
  const verteiler = await verteilerMitZaehler(t);
  if (!verteiler) return;
  await mitHermesAufPostgres(t, { env: { DATABASE_POOLER_URL: verteiler.adresse } }, async ({ srv, sql, aenderungen }) => {
    const vorDemAnruf = verteiler.angenommen();
    const antwort = await rufeAnMit(srv, { to: ZIEL });

    assert.equal(antwort.status, HTTP_OK, await antwort.text());
    const anruf = await anrufAnBis(sql, { ziel: ZIEL, genug: ({ konversation }) => konversation !== null, t, aenderungen });
    assert.deepEqual({ status: anruf.status, grund: anruf.failure_reason }, { status: "active", grund: null });
    assert.ok(vorDemAnruf > 0, "Hermes hat keine Verbindung über den Verteiler geöffnet");
  });
});

test("Liegt ein Auftrag hinter dem Verbindungsverteiler in der Warteschlange, führt Hermes ihn genau einmal aus", ZEITGRENZE, async (t) => {
  const verteiler = await verteilerMitZaehler(t);
  if (!verteiler) return;
  const db = await echteDatenbankMitRolle(t);
  hermesKonfigurieren(t, { databaseUrl: db.adresse, poolerUrl: verteiler.adresse });
  const ausgefuehrt = [];

  await mitWarteschlange(async (queue) => {
    const id = await queue.enqueue({ kind: "provision_number", payload: { numberId: "num_1" }, idempotencyKey: "provision_num_1" });
    await queue.drain(async ({ payload }) => ausgefuehrt.push(payload));
    await queue.drain(async ({ payload }) => ausgefuehrt.push(payload));

    assert.deepEqual(ausgefuehrt, [{ numberId: "num_1" }]);
    await mitVerbindung(db.adresse, async (verbindung) => {
      assert.equal(await zustandInPgBoss({ abfragen: (sql, werte) => verbindung.query(sql, werte) }, id), "done");
    });
    assert.ok(verteiler.angenommen() > 0, "Die Warteschlange hat keine Verbindung über den Verteiler geöffnet");
  });
});

test("Halten sechs Anfragen in Hermes je eine Verbindung ohne offene Transaktion, belegen sie hinter dem Verbindungsverteiler zusammen eine Verbindung der Datenbank", ZEITGRENZE, async (t) => {
  const poolerUrl = verteilerOderUeberspringen(t);
  if (!poolerUrl) return;
  const db = await echteDatenbankMitRolle(t);
  hermesKonfigurieren(t, { databaseUrl: db.adresse, poolerUrl });
  const portal = await createPortalRunner();
  t.after(() => portal._pool.end());
  const belegt = async (offene) => {
    if (offene < 6) return portal.withClient(async (client) => {
      await client.query("SELECT 1");
      return belegt(offene + 1);
    });
    const { rows } = await mitVerbindung(db.adresse, (beobachter) =>
      beobachter.query("SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()"),
    );
    return rows[0].anzahl;
  };

  assert.equal(await belegt(0), 1);
});

test("Dauert eine Abfrage hinter dem Verbindungsverteiler zu lange, bricht die Datenbank sie nach der allgemeinen Frist von 30 Sekunden ab", ZEITGRENZE, async (t) => {
  const verteiler = await verteilerMitZaehler(t);
  if (!verteiler) return;
  const db = await echteDatenbankMitRolle(t);
  hermesKonfigurieren(t, { databaseUrl: db.adresse, poolerUrl: verteiler.adresse });
  const speicher = await import("../../src/store/eingang.js?frist-hinter-dem-verteiler");
  await speicher.oeffneSpeicher();

  const { rows } = await mitPortal((client) => client.query("SELECT current_setting('statement_timeout') AS frist"));

  assert.deepEqual(rows, [{ frist: "30s" }]);
  assert.ok(verteiler.angenommen() > 0, "Die Abfrage lief nicht über den Verteiler");
});

for (const { weg, abfragen } of [
  {
    weg: "der Hauptspeicher",
    abfragen: async () => {
      const speicher = await import("../../src/store/eingang.js?ohne-verteiler");
      await speicher.oeffneSpeicher();
      await speicher.pruefeVerbindung();
    },
  },
  { weg: "das Kundenportal", abfragen: () => mitPortal((client) => client.query("SELECT 1")) },
  { weg: "die Auftragswarteschlange", abfragen: () => mitWarteschlange((queue) => queue.start(["provision_number"])) },
]) {
  test(`Antwortet unter dem Port der Verteileradresse niemand, scheitert ${weg} sichtbar, statt still die direkte Adresse zu nehmen`, ZEITGRENZE, async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    hermesKonfigurieren(t, { databaseUrl: db.adresse, poolerUrl: PORT_OHNE_LAUSCHER });

    await assert.rejects(abfragen(), { code: "ECONNREFUSED" });
  });
}

test("Antwortet unter dem Port der Verteileradresse niemand, wird ein startender Server nicht gesund", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const start = starteHermesAufEchtemPostgres(db.adresse, { DATABASE_POOLER_URL: PORT_OHNE_LAUSCHER });
  t.after(() => start.then((srv) => srv.stop(), () => undefined));

  await assert.rejects(start, /ECONNREFUSED/);
});

async function herzschlagTakt(t, speicher) {
  const herzschlaege = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: HTTP_OK }));
  const warnungen = t.mock.method(console, "warn", () => undefined);
  const takte = new Map();
  const zeit = { jetzt: () => 0, planeTakt: (aufgabe, abstandMs) => takte.set(abstandMs, aufgabe) };
  starteLebenszeichen(HERZSCHLAG, speicher, zeit);
  await takte.get(HERZSCHLAG.herzschlagTaktMs)();
  return { gemeldet: herzschlaege.mock.callCount(), warnungen: warnungen.mock.calls.map(({ arguments: [zeile] }) => zeile) };
}

test("Fällt der Verbindungsverteiler aus, bleibt der Herzschlag aus, und das Protokoll nennt den Grund", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;

  const { gemeldet, warnungen } = await herzschlagTakt(t, { ...pgSpeicherKonfiguration(db.adresse), poolerUrl: PORT_OHNE_LAUSCHER });

  assert.deepEqual(warnungen, ["[lebenszeichen] Datenbankprüfung gescheitert: ECONNREFUSED"]);
  assert.equal(gemeldet, 0, "gemeldete Herzschläge");
});

test("Antwortet der Verbindungsverteiler, aber die Datenbank dahinter nicht, bleibt der Herzschlag aus", ZEITGRENZE, async (t) => {
  const verteiler = await verteilerMitZaehler(t);
  if (!verteiler) return;
  const db = await echteDatenbankMitRolle(t);
  const ohneDatenbank = new URL(db.adresse);
  ohneDatenbank.pathname = `${ohneDatenbank.pathname}_fehlt`;

  const { gemeldet } = await herzschlagTakt(t, { ...pgSpeicherKonfiguration(ohneDatenbank.href), poolerUrl: verteiler.adresse });

  assert.equal(gemeldet, 0, "gemeldete Herzschläge");
  assert.equal(verteiler.angenommen(), 1, "Prüfungen über den Verteiler");
});
