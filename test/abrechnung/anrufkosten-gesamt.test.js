import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, legeMandantAn, neueHermesDatenbank } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 120_000 };
const ANDERER_KUNDE = "t_gesamt_anderer_kunde";
const LESER = "gesamt_leser";

const ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, ended_at,
    call_control_id, el_call_control_id, elevenlabs_conversation_id)
  VALUES ($1, $2, 'tok_' || $1, $3, $4, '2026-03-02T10:00:00.000Z', $5, $6, $7, $8, $9)`;
const ELEVENLABS_ANLEGEN = `INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd)
  VALUES ($1, $2, $3, $4, $5)`;
const TELNYX_ANLEGEN = "INSERT INTO anruf_telnyx_kosten (call_id, bein, tenant_id, kosten_mikro_usd) VALUES ($1, $2, $3, $4)";
const OFFENE_KI_ANTWORT_ANLEGEN = `INSERT INTO anruf_ki_offen (id, tenant_id, call_id, zweck, modell,
    eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, grund)
  VALUES ('ki_' || $1, $2, $1, 'zusammenfassung', 'claude-sonnet-5', 1000, 0, 0, 500, 'preis')`;
const GESAMT_LESEN = `SELECT elevenlabs_mikro_usd::float8 AS elevenlabs, telnyx_mikro_usd::float8 AS telnyx,
    telnyx_gerechnet_mikro_usd::float8 AS telnyx_gerechnet, gesamt_mikro_usd::float8 AS gesamt, vollstaendig
  FROM anruf_kosten_gesamt WHERE call_id = $1`;

const db = await neueHermesDatenbank();
let angelegt = 0;

const ANRUF_OHNE_KOSTEN = Object.freeze({
  tenantId: BOOTSTRAP_TENANT_ID,
  richtung: "outbound",
  status: "completed",
  angenommen: "2026-03-02T10:00:05.000Z",
  beendet: "2026-03-02T10:01:06.000Z",
  leitungen: {},
  gespraech: null,
  elevenlabs: null,
  gerechnet: { minuten: 0, mikroUsd: 0 },
  telnyx: {},
  offeneKiAntwort: false,
});

async function anrufMitKosten(angaben) {
  const { tenantId, richtung, status, angenommen, beendet, leitungen, gespraech, elevenlabs, gerechnet, telnyx, offeneKiAntwort } = { ...ANRUF_OHNE_KOSTEN, ...angaben };
  angelegt += 1;
  const id = `call_gesamt_${angelegt}`;
  await db.query(ANRUF_ANLEGEN, [id, tenantId, richtung, status, angenommen, beendet, leitungen.angerufener, leitungen.elevenlabs, gespraech]);
  if (elevenlabs !== null) await db.query(ELEVENLABS_ANLEGEN, [id, tenantId, elevenlabs, gerechnet.minuten, gerechnet.mikroUsd]);
  for (const [leitung, mikroUsd] of Object.entries(telnyx)) await db.query(TELNYX_ANLEGEN, [id, leitung, tenantId, mikroUsd]);
  if (offeneKiAntwort) await db.query(OFFENE_KI_ANTWORT_ANLEGEN, [id, tenantId]);
  return id;
}

async function gesamtkosten(callId) {
  const { rows } = await db.query(GESAMT_LESEN, [callId]);
  return rows[0];
}

const BEIDE_LEITUNGEN = { angerufener: "cc", elevenlabs: "el" };
const NUR_ANGERUFENER = { angerufener: "cc" };
const MIT_GESPRAECH = { gespraech: "conv_gesamt", elevenlabs: 120_000 };

const VOLLSTAENDIGKEIT = [
  { fall: "eingehend mit Gespräch, beide Leitungen gemeldet", kosten: { richtung: "inbound", ...MIT_GESPRAECH, telnyx: { a: 5_200, b: 1_400 } }, vollstaendig: true },
  { fall: "eingehend mit Gespräch, nur eine Leitung gemeldet", kosten: { richtung: "inbound", ...MIT_GESPRAECH, telnyx: { a: 5_200 } }, vollstaendig: false },
  { fall: "eingehend ohne Gespräch, die eine Leitung gemeldet", kosten: { richtung: "inbound", telnyx: { a: 5_200 } }, vollstaendig: true },
  { fall: "ausgehend, beide Leitungen gemeldet", kosten: { ...MIT_GESPRAECH, leitungen: BEIDE_LEITUNGEN, telnyx: { cc: 42_100, el: 1_200 } }, vollstaendig: true },
  { fall: "ausgehend, die Leitung zu ElevenLabs fehlt", kosten: { ...MIT_GESPRAECH, leitungen: BEIDE_LEITUNGEN, telnyx: { cc: 42_100 } }, vollstaendig: false },
  { fall: "ausgehend, die Leitung zum Angerufenen fehlt", kosten: { ...MIT_GESPRAECH, leitungen: BEIDE_LEITUNGEN, telnyx: { el: 1_200 } }, vollstaendig: false },
  { fall: "ausgehend, statt der Leitung zu ElevenLabs ist eine unbekannte gemeldet", kosten: { ...MIT_GESPRAECH, leitungen: BEIDE_LEITUNGEN, telnyx: { cc: 42_100, fremd: 1_200 } }, vollstaendig: false },
  { fall: "ausgehend ohne Gespräch, die eine Leitung gemeldet", kosten: { leitungen: NUR_ANGERUFENER, telnyx: { cc: 42_100 } }, vollstaendig: true },
  { fall: "ausgehend ohne Gespräch, die eine Leitung mit Betrag 0 gemeldet", kosten: { leitungen: NUR_ANGERUFENER, telnyx: { cc: 0 } }, vollstaendig: true },
  { fall: "ausgehend ohne bekannte Leitung, ein Betrag gemeldet", kosten: { ...MIT_GESPRAECH, telnyx: { a: 42_100 } }, vollstaendig: true },
  { fall: "ausgehend ohne bekannte Leitung, nichts gemeldet", kosten: MIT_GESPRAECH, vollstaendig: false },
  { fall: "angenommen und die Leitung gemeldet, aber ohne Betrag von ElevenLabs", kosten: { gespraech: "conv_gesamt", leitungen: NUR_ANGERUFENER, telnyx: { cc: 42_100 } }, vollstaendig: false },
  { fall: "nicht angenommen mit Gespräch bei ElevenLabs, die Leitung gemeldet, aber ohne Betrag von ElevenLabs", kosten: { angenommen: null, gespraech: "conv_gesamt", leitungen: NUR_ANGERUFENER, telnyx: { cc: 0 } }, vollstaendig: true },
  { fall: "nicht angenommen mit Gespräch bei ElevenLabs, nichts gemeldet", kosten: { angenommen: null, gespraech: "conv_gesamt", leitungen: NUR_ANGERUFENER }, vollstaendig: false },
  { fall: "nicht angenommen, nichts gemeldet", kosten: { angenommen: null, leitungen: NUR_ANGERUFENER, elevenlabs: 0 }, vollstaendig: false },
];

for (const { fall, kosten, vollstaendig } of VOLLSTAENDIGKEIT)
  test(`gesamtkosten: ${fall}: die Summe ist ${vollstaendig ? "vollständig" : "unvollständig"}`, ZEITGRENZE, async () => {
    assert.equal((await gesamtkosten(await anrufMitKosten(kosten))).vollstaendig, vollstaendig);
  });

const SUMMEN = [
  {
    fall: "meldet Telnyx zu einem nicht angenommenen Anruf doch einen Betrag, zählt er, und die Summe ist vollständig",
    kosten: { angenommen: null, leitungen: NUR_ANGERUFENER, elevenlabs: 0, telnyx: { cc: 1_000 } },
    erwartet: { elevenlabs: 0, telnyx: 1_000, telnyx_gerechnet: null, gesamt: 1_000, vollstaendig: true },
  },
  {
    fall: "ein früher gerechneter Telnyx-Betrag steht getrennt da und zählt nicht in die Summe",
    kosten: { ...MIT_GESPRAECH, gerechnet: { minuten: 2, mikroUsd: 80_200 } },
    erwartet: { elevenlabs: 120_000, telnyx: null, telnyx_gerechnet: 80_200, gesamt: 120_000, vollstaendig: false },
  },
  {
    fall: "gibt es neben dem früher gerechneten auch gemeldete Telnyx-Beträge, zählen nur die gemeldeten",
    kosten: { ...MIT_GESPRAECH, leitungen: BEIDE_LEITUNGEN, gerechnet: { minuten: 2, mikroUsd: 80_200 }, telnyx: { cc: 42_100, el: 1_200 } },
    erwartet: { elevenlabs: 120_000, telnyx: 43_300, telnyx_gerechnet: 80_200, gesamt: 163_300, vollstaendig: true },
  },
  {
    fall: "ist der Preis einer KI-Antwort noch offen, stehen die übrigen Beträge da, und die Summe ist unvollständig",
    kosten: { ...MIT_GESPRAECH, leitungen: BEIDE_LEITUNGEN, telnyx: { cc: 42_100, el: 1_200 }, offeneKiAntwort: true },
    erwartet: { elevenlabs: 120_000, telnyx: 43_300, telnyx_gerechnet: null, gesamt: 163_300, vollstaendig: false },
  },
  {
    fall: "läuft der Anruf noch, ist die Summe auch mit gemeldeten Beträgen unvollständig",
    kosten: { status: "active", beendet: null, leitungen: NUR_ANGERUFENER, telnyx: { cc: 42_100 } },
    erwartet: { elevenlabs: null, telnyx: 42_100, telnyx_gerechnet: null, gesamt: 42_100, vollstaendig: false },
  },
];

for (const { fall, kosten, erwartet } of SUMMEN)
  test(`gesamtkosten: ${fall}`, ZEITGRENZE, async () => {
    assert.deepEqual(await gesamtkosten(await anrufMitKosten(kosten)), erwartet);
  });

test("gesamtkosten: ein Kunde sieht nur die Kosten seiner eigenen Anrufe", ZEITGRENZE, async () => {
  await legeMandantAn(db, ANDERER_KUNDE);
  await anrufMitKosten({ leitungen: NUR_ANGERUFENER, telnyx: { cc: 42_100 } });
  const eigener = await anrufMitKosten({ tenantId: ANDERER_KUNDE, leitungen: NUR_ANGERUFENER, telnyx: { cc: 1_200 } });
  await db.exec(`CREATE ROLE ${LESER} NOLOGIN NOBYPASSRLS; GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${LESER};`);

  const sichtbar = await db.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${LESER}`);
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [ANDERER_KUNDE]);
    return (await tx.query("SELECT call_id, telnyx_mikro_usd::float8 AS telnyx, vollstaendig FROM anruf_kosten_gesamt")).rows;
  });

  assert.deepEqual(sichtbar, [{ call_id: eigener, telnyx: 1_200, vollstaendig: true }]);
});
