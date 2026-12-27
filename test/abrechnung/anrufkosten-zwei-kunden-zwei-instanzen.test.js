import assert from "node:assert/strict";
import { test } from "node:test";

import { macheAnrufkostenLauf } from "../../src/billing/anrufkosten-lauf.ts";
import { config } from "../../src/config.ts";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { poolAufPglite } from "./server-mit-testdatenbank.js";

const KUNDE_A = "t_9478_a";
const KUNDE_B = "t_9478_b";
const JETZT_MS = Date.parse("2026-03-02T10:00:00.000Z");
const MOBILNUMMER = "+4915112345678";
const EIGENE_NUMMER = "+493012345678";

const ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    answered_at, ended_at, max_duration_s, provider, elevenlabs_conversation_id)
  VALUES ($1, $2, 'tok_' || $1, $3, 'completed', '+15005550006', $4, 'Termin vereinbaren', $5, $5, $6, 600, 'telnyx', $7)`;
const KOSTENZEILEN_LESEN = `SELECT call_id, tenant_id, elevenlabs_mikro_usd::float8 AS elevenlabs, telnyx_minuten::float8 AS minuten,
    telnyx_mikro_usd::float8 AS telnyx FROM anruf_kosten ORDER BY call_id`;

const AUSGEHEND_61_S = { direction: "outbound", to: MOBILNUMMER, annahme: "2026-03-02T09:54:00.000Z", ende: "2026-03-02T09:55:01.000Z" };
const EINGEHEND_30_S = { direction: "inbound", to: EIGENE_NUMMER, annahme: "2026-03-02T09:54:00.000Z", ende: "2026-03-02T09:54:30.000Z" };

const gespraech = (betragUsd, dauerSekunden) => ({ status: "done", metadata: { cost_fiat: betragUsd, call_duration_secs: dauerSekunden } });

async function oeffneWelt() {
  const db = await pgliteAlsRolleOhneSuperuser();
  Object.assign(config.store, pgSpeicherKonfiguration("postgres://anrufkosten-zwei-kunden.invalid/hermes"));
  poolAufPglite(db);
  const speicher = await oeffneSpeicherAn(await import("../../src/store/eingang.js"));
  const imKunden = async (tenantId, sql, werte) => {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
    const { rows } = await db.query(sql, werte);
    await db.query("SELECT set_config('app.current_tenant', '', false)");
    return rows.map((zeile) => ({ ...zeile }));
  };
  for (const tenantId of [KUNDE_A, KUNDE_B]) await imKunden(tenantId, "INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [tenantId]);
  return {
    beendeterAnruf: (id, tenantId, { direction, to, annahme, ende }) =>
      imKunden(tenantId, ANRUF_ANLEGEN, [id, tenantId, direction, to, annahme, ende, id.replace("call_", "conv_")]),
    kostenzeilen: (tenantId) => imKunden(tenantId, KOSTENZEILEN_LESEN),
    instanz: (leseGespraech) =>
      macheAnrufkostenLauf({
        speicher: speicher.anrufkosten,
        leseGespraech,
        loescheGespraech: async () => ({ accepted: true, status: 200 }),
        jetzt: () => JETZT_MS,
      }),
  };
}

const welt = await oeffneWelt();

test("anrufkosten: haben zwei Kunden je einen beendeten Anruf, bekommt jeder genau seine Kosten in der richtigen Höhe", async () => {
  await welt.beendeterAnruf("call_zk_a", KUNDE_A, AUSGEHEND_61_S);
  await welt.beendeterAnruf("call_zk_b", KUNDE_B, EINGEHEND_30_S);
  const beiElevenLabs = { conv_zk_a: gespraech(0.12, 61), conv_zk_b: gespraech(0.05, 30) };

  await welt.instanz(async (gespraechId) => beiElevenLabs[gespraechId]).sammeln();

  assert.deepEqual(
    await welt.kostenzeilen(KUNDE_A),
    [{ call_id: "call_zk_a", tenant_id: KUNDE_A, elevenlabs: 120_000, minuten: 2, telnyx: 80_200 }],
    "Kunde A: 61 Sekunden ausgehend zu einer Mobilnummer, 0,12 USD bei ElevenLabs",
  );
  assert.deepEqual(
    await welt.kostenzeilen(KUNDE_B),
    [{ call_id: "call_zk_b", tenant_id: KUNDE_B, elevenlabs: 50_000, minuten: 1, telnyx: 18_700 }],
    "Kunde B: 30 Sekunden eingehend, 0,05 USD bei ElevenLabs",
  );
});

test("anrufkosten: bearbeiten zwei Instanzen denselben Anruf gleichzeitig, steht er danach einmal und mit einfachem Betrag in den Kosten", async () => {
  await welt.beendeterAnruf("call_zi_gleichzeitig", KUNDE_A, AUSGEHEND_61_S);
  const beideHabenGefragt = Promise.withResolvers();
  const antwortKommt = Promise.withResolvers();
  let anfragen = 0;
  const gehalteneAntwort = async () => {
    anfragen += 1;
    if (anfragen === 2) beideHabenGefragt.resolve();
    await antwortKommt.promise;
    return gespraech(0.12, 61);
  };

  const laeufe = [welt.instanz(gehalteneAntwort).sammeln(), welt.instanz(gehalteneAntwort).sammeln()];
  await Promise.race([beideHabenGefragt.promise, ...laeufe]);
  antwortKommt.resolve();
  await Promise.all(laeufe);

  assert.equal(anfragen, 2, "Voraussetzung: beide Instanzen haben den Anruf gelesen, bevor eine gebucht hat");
  const zeilen = await welt.kostenzeilen(KUNDE_A);
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.call_id === "call_zi_gleichzeitig"),
    [{ call_id: "call_zi_gleichzeitig", tenant_id: KUNDE_A, elevenlabs: 120_000, minuten: 2, telnyx: 80_200 }],
  );
});
