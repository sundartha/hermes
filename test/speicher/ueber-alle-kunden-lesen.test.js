import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { starteWeiche } from "../gemeinsam/einfrierbare-leitung.js";
import { SYSTEM_LESER } from "../gemeinsam/system-leser.js";
import { mitSchritten } from "../../src/store/eingang.js";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { befuellteDatenbank } from "../last/bestand-welt.js";
import { liesUeberAlleKunden } from "../pg-helpers.js";

const ZWEI_KUNDEN = [
  { mandant: "kunde-a", konten: [], anrufe: 1 },
  { mandant: "kunde-b", konten: [], anrufe: 2 },
];
const ANRUFE_SQL = "SELECT id, tenant_id FROM call WHERE status = $1 ORDER BY id";
const LAGE_SQL = "SELECT pg_backend_pid() AS verbindung, current_user AS rolle, (SELECT count(*)::int FROM call) AS anrufe";
const TABELLE_FEHLT = "42P01";
const FEHLENDES_RECHT = "42501";
const ABFRAGE_ABGEBROCHEN = "57014";
const FRIST_MS = 200;
const LAENGST_ABGELAUFEN_MS = 10 * FRIST_MS;
const RUNDEN_BIS_ALLES_ANGEKOMMEN = 10;

async function rundenVergehen() {
  for (let runde = 0; runde < RUNDEN_BIS_ALLES_ANGEKOMMEN; runde += 1) await new Promise((fertig) => setImmediate(fertig));
}

const sendet = (client) => (text, werte) => client.query(text, werte);

function ohneRollback(client) {
  return async (text, werte) => {
    if (/^\s*ROLLBACK\b/i.test(text)) throw new Error("ROLLBACK gestört");
    return client.query(text, werte);
  };
}

function runnerFuer(pool, abfrageAn) {
  return mitSchritten({
    async withClient(arbeit) {
      const client = await pool.connect();
      let verworfen;
      try {
        return await arbeit({ query: abfrageAn(client) }, (fehler) => {
          verworfen = fehler;
        });
      } finally {
        client.release(verworfen);
      }
    },
  });
}

function poolMitEinerVerbindung(adresse) {
  const pool = new pg.Pool({ connectionString: adresse, max: 1 });
  const getrennt = [];
  pool.on("connect", (client) => getrennt.push(new Promise((fertig) => client.once("end", fertig))));
  const schliessen = async () => {
    await pool.end();
    await Promise.all(getrennt);
  };
  return { pool, schliessen };
}

const mitEinerVerbindung = (name, arbeit, abfrageAn = sendet) =>
  test(name, async (t) => {
    const db = await befuellteDatenbank(t, ZWEI_KUNDEN);
    if (!db) return;
    const { pool, schliessen } = poolMitEinerVerbindung(db.adresse);
    try {
      const lage = async () => (await pool.query(LAGE_SQL)).rows[0];
      await arbeit({ runner: runnerFuer(pool, abfrageAn), lage, rolle: db.rolle });
    } finally {
      await schliessen();
    }
  });

mitEinerVerbindung("Hermes liest mit einer Abfrage die passenden Zeilen aller Kunden", async ({ runner }) => {
  assert.deepEqual(await liesUeberAlleKunden(runner, ANRUFE_SQL, { werte: ["completed"] }), [
    { id: "kunde-a-anruf-0", tenant_id: "kunde-a" },
    { id: "kunde-b-anruf-0", tenant_id: "kunde-b" },
    { id: "kunde-b-anruf-1", tenant_id: "kunde-b" },
  ]);
});

mitEinerVerbindung("Auch eine Abfrage ohne Werte liest die Zeilen aller Kunden", async ({ runner }) => {
  assert.deepEqual(await liesUeberAlleKunden(runner, "SELECT tenant_id, count(*)::int AS anrufe FROM call GROUP BY tenant_id ORDER BY tenant_id"), [
    { tenant_id: "kunde-a", anrufe: 1 },
    { tenant_id: "kunde-b", anrufe: 2 },
  ]);
});

mitEinerVerbindung("Nach dem Lesen über alle Kunden sieht dieselbe Verbindung ohne Kunde wieder keine Zeile", async ({ runner, lage, rolle }) => {
  const { verbindung } = await lage();
  assert.equal((await liesUeberAlleKunden(runner, ANRUFE_SQL, { werte: ["completed"] })).length, 3);
  assert.deepEqual(await lage(), { verbindung, rolle, anrufe: 0 });
});

mitEinerVerbindung("Scheitert die Abfrage über alle Kunden, sieht dieselbe Verbindung ohne Kunde wieder keine Zeile", async ({ runner, lage, rolle }) => {
  const { verbindung } = await lage();
  await assert.rejects(liesUeberAlleKunden(runner, "SELECT 1 FROM gibt_es_nicht"), { code: TABELLE_FEHLT });
  assert.deepEqual(await lage(), { verbindung, rolle, anrufe: 0 });
});

mitEinerVerbindung("Ein Schreibversuch über alle Kunden wird abgewiesen, ändert nichts, und dieselbe Verbindung sieht ohne Kunde wieder keine Zeile", async ({ runner, lage, rolle }) => {
  const { verbindung } = await lage();
  await assert.rejects(liesUeberAlleKunden(runner, "DELETE FROM call WHERE status = $1", { werte: ["completed"] }), { code: FEHLENDES_RECHT });
  assert.deepEqual(await lage(), { verbindung, rolle, anrufe: 0 });
  assert.equal((await liesUeberAlleKunden(runner, ANRUFE_SQL, { werte: ["completed"] })).length, 3);
});

mitEinerVerbindung(
  "Scheitert nach dem Abfragefehler auch das ROLLBACK, bekommt die nächste Anfrage eine neue Verbindung, und der Aufrufer sieht den Abfragefehler",
  async ({ runner, lage, rolle }) => {
    const vorher = await lage();
    await assert.rejects(liesUeberAlleKunden(runner, "SELECT 1 FROM gibt_es_nicht"), { code: TABELLE_FEHLT });
    const { verbindung, ...nachher } = await lage();
    assert.notEqual(verbindung, vorher.verbindung, "die kaputte Verbindung ist weggeworfen");
    assert.deepEqual(nachher, { rolle, anrufe: 0 });
  },
  ohneRollback,
);

mitEinerVerbindung("Enthält ein Wert SQL, wird er nur verglichen, und die Verbindung behält ihre Rolle", async ({ runner, lage, rolle }) => {
  const { verbindung } = await lage();
  const wert = `x'; SET ROLE ${SYSTEM_LESER}; --`;
  assert.deepEqual(await liesUeberAlleKunden(runner, "SELECT $1::text AS wert, count(*)::int AS treffer FROM call WHERE tenant_id = $1", { werte: [wert] }), [{ wert, treffer: 0 }]);
  assert.deepEqual(await lage(), { verbindung, rolle, anrufe: 0 });
});

mitEinerVerbindung("Dauert die Abfrage länger als ihre Frist, bricht die Datenbank sie ab, und dieselbe Verbindung liest weiter", async ({ runner, lage, rolle }) => {
  const { verbindung } = await lage();
  await assert.rejects(liesUeberAlleKunden(runner, "SELECT pg_sleep(3)", { fristMs: FRIST_MS }), { code: ABFRAGE_ABGEBROCHEN });
  assert.deepEqual(await lage(), { verbindung, rolle, anrufe: 0 });
});

test("Antwortet die Datenbank mehrmals nacheinander gar nicht, gibt jede Abfrage mit Frist ihre Verbindung her, und die nächste Anfrage läuft", { timeout: 120_000 }, async (t) => {
  const db = await befuellteDatenbank(t, ZWEI_KUNDEN);
  if (!db) return;
  const leitung = await starteWeiche(new URL(db.adresse));
  const adresse = new URL(db.adresse);
  adresse.hostname = "127.0.0.1";
  adresse.port = String(leitung.port);
  const { pool, schliessen } = poolMitEinerVerbindung(adresse.href);
  pool.on("error", () => {});
  pool.on("connect", (client) => client.on("error", () => {}));
  steuereTestUhr({ art: "anhalten" });
  try {
    const verlauf = [];
    for (let runde = 0; runde < 3; runde += 1) {
      const { rows: andere } = await pool.query("SELECT 'andere Anfrage läuft' AS lage");
      verlauf.push(andere[0].lage);
      leitung.einfrieren();
      let ausgang = "hält die Verbindung fest";
      liesUeberAlleKunden(runnerFuer(pool, sendet), ANRUFE_SQL, { werte: ["completed"], fristMs: FRIST_MS }).then(
        () => (ausgang = "gelesen"),
        () => (ausgang = "gescheitert"),
      );
      await rundenVergehen();
      steuereTestUhr({ art: "vorstellen", ms: LAENGST_ABGELAUFEN_MS });
      await rundenVergehen();
      verlauf.push(ausgang);
      if (ausgang !== "gescheitert") break;
      leitung.auftauen();
    }
    assert.deepEqual(verlauf, ["andere Anfrage läuft", "gescheitert", "andere Anfrage läuft", "gescheitert", "andere Anfrage läuft", "gescheitert"]);
  } finally {
    leitung.schliessen();
    await schliessen();
  }
});
