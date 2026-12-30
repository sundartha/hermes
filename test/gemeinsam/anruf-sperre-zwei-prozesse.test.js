import assert from "node:assert/strict";
import { once } from "node:events";
import pg from "pg";
import test from "node:test";

import { abrufMitFrist } from "./antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import {
  mitHermesAufPostgresHartNeustartbar,
  neueAnrufe,
  postgresVorhanden,
  seedeMandant,
  starteAnAnbieter,
  starteAttrappeMitGespraechsende,
} from "../anrufe/hermes-mit-postgres.js";
import { EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const MANDANT_IDS = [0, 1].map((index) => `tenant_as_pg_${index}`).join(",");
const EL_WEG = Object.freeze({
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_AGENT_ID: "agent_as_pg",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_as_pg",
  ELEVENLABS_API_KEY: "el-as-pg-schluessel",
  ELEVENLABS_INBOUND_TENANT_IDS: MANDANT_IDS,
  ELEVENLABS_RESULT_POLL_MS: "60000",
});
const MANDANTEN = [0, 1].map((index) => ({
  id: `tenant_as_pg_${index}`,
  sub: `sub-as-pg-${index}`,
  e164: `+4930555000${400 + index}`,
}));
const ZIEL_A = "+4915112340101";
const ZIEL_B = "+4915112340102";
const ANRUFE_SQL = "SELECT tenant_id AS \"tenantId\", to_e164 AS ziel FROM call ORDER BY seq";
const TABELLE_SPERREN_SQL = "LOCK TABLE call IN SHARE ROW EXCLUSIVE MODE";
const WARTENDE_SQL = `SELECT locktype, count(*)::int AS anzahl FROM pg_locks WHERE NOT granted AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database()) GROUP BY locktype`;

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function mitZweiProzessen(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const anbieter = await starteAttrappeMitGespraechsende({ t });
  const gestartet = [];
  const starte = async () => {
    const instanz = await starteAnAnbieter({ ...db, t }, anbieter, EL_WEG);
    gestartet.push(instanz);
    return instanz;
  };
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  try {
    await (await starte()).stop();
    for (const mandant of MANDANTEN) await seedeMandant(sql, mandant);
    const sperren = await sperrAenderungen(t, db.adresse);
    const a = await starte();
    const b = await starte();
    return await lauf({ a, b, anbieter, sql, warten: { t, sql, sperren } });
  } finally {
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await anbieter.schliessen();
    await verwaltung.end();
  }
}

async function rufeAn(prozess, mandant, ziel) {
  const antwort = await abrufMitFrist(
    `${prozess.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Identity": mandant.sub },
      body: JSON.stringify({ to: ziel, objective: `Auftrag ${ziel}`, opening_sentence: `Es geht um Folgendes: Auftrag ${ziel}.` }),
    },
  );
  return { status: antwort.status, body: await antwort.json() };
}

const wartendeNachArt = async (sql) =>
  Object.fromEntries((await sql(WARTENDE_SQL)).rows.map((zeile) => [zeile.locktype, zeile.anzahl]));

async function wartendeImAbbild(sperren) {
  const nachArt = {};
  for (const { locktype } of (await sperren.lesen()).sperren) nachArt[locktype] = (nachArt[locktype] ?? 0) + 1;
  return nachArt;
}

const wartendeBis = ({ t, sperren }, genug) =>
  warteBis(t, { quellen: [sperren] }, async () => genug(await wartendeImAbbild(sperren)));

const mandantWartendeBis = ({ t, sql, sperren }, mandant, anzahl) =>
  warteBis(t, { quellen: [sperren] }, async () => {
    await sperren.lesen();
    return (await wartendeAufMandantSperre(sql, mandant)) === anzahl;
  });

async function mitTabellensperre(sql, arbeit) {
  await sql("BEGIN");
  await sql(TABELLE_SPERREN_SQL);
  try {
    return await arbeit();
  } finally {
    await sql("COMMIT");
  }
}

async function gleichzeitig(warten, mandant, [ersterAuftrag, zweiterAuftrag]) {
  const { sql } = warten;
  await sql(MANDANT_SPERRE_NEHMEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, mandant.id]);
  let antworten;
  try {
    const erste = ersterAuftrag();
    await mandantWartendeBis(warten, mandant, 1);
    const zweite = zweiterAuftrag();
    await mandantWartendeBis(warten, mandant, 2);
    antworten = Promise.all([erste, zweite]);
  } finally {
    await sql(MANDANT_SPERRE_GEBEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, mandant.id]);
  }
  return antworten;
}

const summe = (wartende) => Object.values(wartende).reduce((a, b) => a + b, 0);

test(
  "zwei Prozesse, gleichzeitig dieselbe Nummer desselben Mandanten: eine call-Zeile, ein Waehlauftrag, die zweite Antwort ist deduplicated mit derselben callId",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, b, anbieter, sql, warten }) => {
      const antworten = await gleichzeitig(
        warten,
        MANDANTEN[0],
        [() => rufeAn(a, MANDANTEN[0], ZIEL_A), () => rufeAn(b, MANDANTEN[0], ZIEL_A)],
      );
      assert.deepEqual(antworten.map((antwort) => antwort.status), [HTTP_OK, HTTP_OK]);
      assert.deepEqual(antworten.map((antwort) => antwort.body.deduplicated).sort(), [false, true]);
      assert.equal(antworten[0].body.callId, antworten[1].body.callId);
      const { rows } = await sql(ANRUFE_SQL);
      assert.deepEqual(rows, [{ tenantId: MANDANTEN[0].id, ziel: ZIEL_A }]);
      assert.equal(anbieter.starts().length, 1, "ElevenLabs bekommt genau einen Waehlauftrag");
    });
  },
);

test(
  "zwei Prozesse, gleichzeitig verschiedene Mandanten: die Sperre des einen blockiert den anderen nicht, jeder Anruf gehoert seinem Mandanten",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, b, anbieter, sql, warten }) => {
      const antworten = await mitTabellensperre(sql, async () => {
        const erste = rufeAn(a, MANDANTEN[0], ZIEL_A);
        await wartendeBis(warten, (wartende) => wartende.relation === 1);
        const zweite = rufeAn(b, MANDANTEN[1], ZIEL_A);
        await wartendeBis(warten, (gezaehlt) => summe(gezaehlt) >= 2);
        const wartende = await wartendeNachArt(sql);
        assert.equal(wartende.advisory, undefined, "der zweite Mandant wartet nicht auf die Sperre des ersten");
        return { antworten: Promise.all([erste, zweite]) };
      }).then(({ antworten: ergebnis }) => ergebnis);
      assert.deepEqual(antworten.map((antwort) => [antwort.status, antwort.body.deduplicated]), [
        [HTTP_OK, false],
        [HTTP_OK, false],
      ]);
      assert.notEqual(antworten[0].body.callId, antworten[1].body.callId);
      const { rows } = await sql(ANRUFE_SQL);
      assert.deepEqual(rows.map((zeile) => zeile.tenantId).sort(), MANDANTEN.map((mandant) => mandant.id));
      assert.equal(anbieter.starts().length, 2);
    });
  },
);

test(
  "zwei Prozesse, gleichzeitig zwei Nummern desselben Mandanten: beide Anrufe entstehen nacheinander",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, b, sql, warten }) => {
      const antworten = await gleichzeitig(
        warten,
        MANDANTEN[0],
        [() => rufeAn(a, MANDANTEN[0], ZIEL_A), () => rufeAn(b, MANDANTEN[0], ZIEL_B)],
      );
      assert.deepEqual(antworten.map((antwort) => [antwort.status, antwort.body.deduplicated]), [
        [HTTP_OK, false],
        [HTTP_OK, false],
      ]);
      assert.deepEqual((await sql(ANRUFE_SQL)).rows.map((zeile) => zeile.ziel).sort(), [ZIEL_A, ZIEL_B]);
    });
  },
);

const ANRUF_SPERRE_NAMENSRAUM = 2667;
const MANDANT_SPERRE_NEHMEN_SQL = "SELECT pg_advisory_lock($1, hashtext($2))";
const MANDANT_SPERRE_GEBEN_SQL = "SELECT pg_advisory_unlock($1, hashtext($2))";
const SPERRE_HALTER_SQL = "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())";
const WARTENDE_MANDANT_SPERREN_SQL =
  "SELECT count(*)::int AS anzahl FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = $1 AND objid = hashtext($2)::oid AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())";
const wartendeAufMandantSperre = async (sql, mandant) => {
  const { rows } = await sql(WARTENDE_MANDANT_SPERREN_SQL, [ANRUF_SPERRE_NAMENSRAUM, mandant.id]);
  return rows[0].anzahl;
};
const HTTP_UNAVAILABLE = 503;
const WARTEN_AUF_MANDANT_ABBRECHEN_SQL =
  "SELECT pg_cancel_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = $1 AND objid = hashtext($2)::oid AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())";

test(
  "zwei Prozesse: bricht die Datenbank das Warten auf die Sperre des Mandanten ab, antwortet place_call 503, legt nichts an und waehlt nicht; danach laeuft der naechste Anruf sofort",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, anbieter, sql, warten }) => {
      await sql(MANDANT_SPERRE_NEHMEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
      let blockiert;
      try {
        const anruf = rufeAn(a, MANDANTEN[0], ZIEL_A);
        await mandantWartendeBis(warten, MANDANTEN[0], 1);
        await sql(WARTEN_AUF_MANDANT_ABBRECHEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
        blockiert = await anruf;
      } finally {
        await sql(MANDANT_SPERRE_GEBEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
      }
      assert.equal(blockiert.status, HTTP_UNAVAILABLE);
      assert.equal(blockiert.body.error, "call_not_created");
      assert.equal((await sql(ANRUFE_SQL)).rows.length, 0, "keine call-Zeile angelegt");
      assert.equal(anbieter.starts().length, 0, "nichts gewaehlt");
      assert.equal((await rufeAn(a, MANDANTEN[0], ZIEL_A)).status, HTTP_OK);
      await wartendeBis(warten, (wartende) => summe(wartende) === 0);
    });
  },
);

test(
  "zwei Prozesse: ein anderer Mandant wartet nicht auf die gehaltene Sperre eines Mandanten",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, sql }) => {
      await sql(MANDANT_SPERRE_NEHMEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
      try {
        const antwort = await rufeAn(a, MANDANTEN[1], ZIEL_A);
        assert.equal(antwort.status, HTTP_OK);
      } finally {
        await sql(MANDANT_SPERRE_GEBEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
      }
    });
  },
);

test(
  "zwei Prozesse: wartet ein Anruf des einen Mandanten auf dessen gehaltene Sperre, antwortet place_call eines anderen Mandanten auf derselben Instanz sofort",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, sql, warten }) => {
      await sql(MANDANT_SPERRE_NEHMEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
      let wartender;
      try {
        wartender = rufeAn(a, MANDANTEN[0], ZIEL_A);
        await mandantWartendeBis(warten, MANDANTEN[0], 1);
        const anderer = await rufeAn(a, MANDANTEN[1], ZIEL_B);
        assert.equal(anderer.status, HTTP_OK);
        assert.equal(anderer.body.deduplicated, false);
        assert.equal(await wartendeAufMandantSperre(sql, MANDANTEN[0]), 1, "der erste Mandant wartet noch, als der andere antwortet");
      } finally {
        await sql(MANDANT_SPERRE_GEBEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
      }
      const erster = await wartender;
      assert.equal(erster.status, HTTP_OK);
      assert.equal(erster.body.deduplicated, false);
    });
  },
);

test(
  "zwei Prozesse: bricht die Verbindung mit der Sperre ab, antwortet place_call 503, legt nichts an und waehlt nicht, der Fehler wird gemeldet und der naechste Anruf laeuft",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, anbieter, sql, warten }) => {
      const antwort = await mitTabellensperre(sql, async () => {
        const anruf = rufeAn(a, MANDANTEN[0], ZIEL_A);
        await wartendeBis(warten, (wartende) => wartende.relation === 1);
        for (const { pid } of (await sql(SPERRE_HALTER_SQL)).rows) await sql("SELECT pg_terminate_backend($1)", [pid]);
        return { antwort: anruf };
      }).then(({ antwort: anruf }) => anruf);
      assert.equal(antwort.status, HTTP_UNAVAILABLE);
      assert.equal(antwort.body.error, "call_not_created");
      assert.equal((await sql(ANRUFE_SQL)).rows.length, 0, "keine call-Zeile angelegt");
      assert.equal(anbieter.starts().length, 0, "nichts gewaehlt");
      assert.equal((await rufeAn(a, MANDANTEN[0], ZIEL_B)).status, HTTP_OK);
    });
  },
);

const HTTP_TOO_MANY = 429;
const ZIEL_C = "+4915112340103";
const PLATZ_SPERRE_NEHMEN_SQL = "SELECT pg_advisory_lock(2665, 1)";
const PLATZ_SPERRE_GEBEN_SQL = "SELECT pg_advisory_unlock(2665, 1)";
const WARTET_AUF_ANLEGEN_SQL = `SELECT l.pid FROM pg_locks l JOIN pg_stat_activity s ON s.pid = l.pid
  WHERE l.locktype = 'relation' AND l.relation = 'call'::regclass AND NOT l.granted
    AND s.datname = current_database() AND s.query LIKE '%INSERT INTO call%'`;
const WARTET_AUF_PLATZ_SQL = `SELECT l.pid FROM pg_locks l JOIN pg_stat_activity s ON s.pid = l.pid
  WHERE l.locktype = 'advisory' AND NOT l.granted AND l.classid = 2665 AND l.objid = 1
    AND s.datname = current_database()`;
const BACKEND_LEBT_SQL = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE pid = $1";
const ANRUFE_DES_MANDANTEN_SQL = "SELECT id FROM call WHERE tenant_id = $1 ORDER BY seq";
const PLAETZE_DES_MANDANTEN_SQL = `SELECT DISTINCT call_id AS "callId" FROM leitungsplatz
  WHERE tenant_id = $1 AND richtung = 'ausgehend' ORDER BY 1`;
const ALLE_PLAETZE_DES_MANDANTEN_SQL = "SELECT call_id FROM leitungsplatz WHERE tenant_id = $1";
const ABGELEGTE_SAETZE_SQL = "SELECT token_hash FROM tts_ablage";

async function anrufIdsDes(sql, mandantId) {
  const { rows } = await sql(ANRUFE_DES_MANDANTEN_SQL, [mandantId]);
  return rows.map((zeile) => zeile.id);
}

async function platzAnrufeDes(sql, mandantId) {
  const { rows } = await sql(PLAETZE_DES_MANDANTEN_SQL, [mandantId]);
  return rows.map((zeile) => zeile.callId);
}

const einzigerWartender = ({ t, sql, sperren }, abfrage) =>
  warteBis(t, { quellen: [sperren] }, async () => {
    await sperren.lesen();
    const { rows } = await sql(abfrage);
    return rows.length === 1 ? rows[0].pid : null;
  });

const backendBeendet = ({ t, sql, sperren }, pid) =>
  warteBis(t, { quellen: [sperren] }, async () => {
    await sperren.lesen();
    const { rows } = await sql(BACKEND_LEBT_SQL, [pid]);
    return rows[0].anzahl === 0;
  });

async function mitHartBeendbarerInstanz(t, lauf) {
  await mitHermesAufPostgresHartNeustartbar(t, {}, async ({ srv, anbieter, db, sql, neustartHart }) => {
    const halter = new pg.Client({ connectionString: adminAdresse(db.adresse) });
    await halter.connect();
    try {
      const sperren = await sperrAenderungen(t, db.adresse);
      const halterSql = (text, parameter) => halter.query(text, parameter);
      return await lauf({ srv, anbieter, sql, neustartHart, halterSql, warten: { t, sql, sperren } });
    } finally {
      await halter.end();
    }
  });
}

async function brichAbWaehrend({ srv, neustartHart, halterSql, warten }, { halten, freigeben, wartetSql }) {
  await halten(halterSql);
  let pid;
  let neustart;
  try {
    const antwort = neueAnrufe().rufeAn(srv).catch((fehler) => fehler);
    pid = await einzigerWartender(warten, wartetSql);
    const beendet = once(srv.child, "exit");
    neustart = neustartHart();
    await beendet;
    await antwort;
  } finally {
    await freigeben(halterSql);
  }
  await backendBeendet(warten, pid);
  await neustart;
}

async function nichtsVomMandanten(sql, anbieter) {
  assert.deepEqual(await anrufIdsDes(sql, BOOTSTRAP_TENANT_ID), [], "keine call-Zeile");
  const { rows } = await sql(ALLE_PLAETZE_DES_MANDANTEN_SQL, [BOOTSTRAP_TENANT_ID]);
  assert.deepEqual(rows, [], "kein belegter Leitungsplatz");
  assert.equal(anbieter.starts().length, 0, "nichts gewaehlt");
}

test(
  "zwei Prozesse, Hoechstzahl gleichzeitiger Anrufe des Kunden: bei einem laufenden Anruf entsteht aus zwei gleichzeitigen Anfragen an beide Instanzen genau ein weiterer, der andere bekommt 429 gleichzeitig_limit",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, b, anbieter, sql, warten }) => {
      const erster = await rufeAn(a, MANDANTEN[0], ZIEL_A);
      assert.equal(erster.status, HTTP_OK);
      const antworten = await gleichzeitig(
        warten,
        MANDANTEN[0],
        [() => rufeAn(b, MANDANTEN[0], ZIEL_B), () => rufeAn(a, MANDANTEN[0], ZIEL_C)],
      );
      const angenommen = antworten.filter((antwort) => antwort.status === HTTP_OK);
      const abgelehnt = antworten.filter((antwort) => antwort.status !== HTTP_OK);
      assert.equal(angenommen.length, 1, JSON.stringify(antworten));
      assert.deepEqual(
        abgelehnt.map((antwort) => [antwort.status, antwort.body]),
        [[HTTP_TOO_MANY, { error: "gleichzeitig_limit", reason: "gleichzeitig_limit" }]],
      );
      const [weiterer] = angenommen;
      const gewaehlt = [erster.body.callId, weiterer.body.callId].sort();
      assert.deepEqual(await platzAnrufeDes(sql, MANDANTEN[0].id), gewaehlt);
      assert.deepEqual((await anrufIdsDes(sql, MANDANTEN[0].id)).sort(), gewaehlt);
      assert.equal(anbieter.starts().length, 2);
    });
  },
);

test(
  "endet die Instanz hart, waehrend sie die call-Zeile schreiben will, bleibt weder ein Anruf noch ein belegter Leitungsplatz zurueck",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitHartBeendbarerInstanz(t, async (lauf) => {
      await brichAbWaehrend(lauf, {
        halten: async (halterSql) => {
          await halterSql("BEGIN");
          await halterSql(TABELLE_SPERREN_SQL);
        },
        freigeben: (halterSql) => halterSql("COMMIT"),
        wartetSql: WARTET_AUF_ANLEGEN_SQL,
      });
      await nichtsVomMandanten(lauf.sql, lauf.anbieter);
    });
  },
);

test(
  "endet die Instanz hart, waehrend sie auf die Sperre der Leitungsplaetze wartet, bleibt weder ein Anruf noch ein belegter Leitungsplatz zurueck",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitHartBeendbarerInstanz(t, async (lauf) => {
      await brichAbWaehrend(lauf, {
        halten: (halterSql) => halterSql(PLATZ_SPERRE_NEHMEN_SQL),
        freigeben: (halterSql) => halterSql(PLATZ_SPERRE_GEBEN_SQL),
        wartetSql: WARTET_AUF_PLATZ_SQL,
      });
      await nichtsVomMandanten(lauf.sql, lauf.anbieter);
    });
  },
);

test(
  "zwei Prozesse: solange der Anruf auf die Sperre des Mandanten wartet, ist beim Anbieter nichts gestartet und kein Vorspann erzeugt; beides kommt erst nach der Freigabe",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, anbieter, sql, warten }) => {
      await sql(MANDANT_SPERRE_NEHMEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
      let anruf;
      try {
        anruf = rufeAn(a, MANDANTEN[0], ZIEL_A);
        await mandantWartendeBis(warten, MANDANTEN[0], 1);
        assert.equal(anbieter.starts().length, 0, "kein Start beim Anbieter unter der Sperre");
        assert.equal(anbieter.sprachausgaben(), 0, "keine Sprachausgabe beim Anbieter bestellt unter der Sperre");
        assert.deepEqual((await sql(ABGELEGTE_SAETZE_SQL)).rows, [], "kein Satz abgelegt unter der Sperre");
      } finally {
        await sql(MANDANT_SPERRE_GEBEN_SQL, [ANRUF_SPERRE_NAMENSRAUM, MANDANTEN[0].id]);
      }
      const antwort = await anruf;
      assert.equal(antwort.status, HTTP_OK);
      assert.equal(anbieter.starts().length, 1, "ein Start beim Anbieter nach der Freigabe");
      assert.equal(anbieter.sprachausgaben(), 1, "eine Sprachausgabe nach der Freigabe");
    });
  },
);
