import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufstartOhneDatenbank } from "../gemeinsam/anrufstart-ohne-datenbank.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteBis } from "../pg-helpers.js";
import { AENDERUNGEN_DER_WARTESCHLANGE_MELDEN_SQL, mitZweiHermesAufPostgres, postgresVorhanden, rufeAnMit } from "./hermes-mit-postgres.js";
import { CONSULT_ON } from "../mcp-draht-pfade.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const ZIEL = "+4915112340044";
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const EXIT_OK = 0;
const EL_PLAETZE = 4;
const WAHL_PFAD = "/v2/calls";
const SERVER_FRIST_MS = "6000";
const AUFTRAG_BEENDET = ["completed", "failed", "cancelled"];
const JOB_SQL = "SELECT state FROM pgboss.job WHERE name = 'anrufstart'";
const ABLAGE_SQL = "SELECT count(*)::int AS anzahl FROM pgboss.job WHERE name = 'anrufstart_totpost'";
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $2, now() + interval '1 hour')`;
const PLAETZE_LEEREN_SQL = "DELETE FROM leitungsplatz";
const ANRUF_SQL = "SELECT status, failure_reason, call_control_id FROM call WHERE id = $1";
const KEY_FACTS_SQL = "SELECT context->'key_facts' AS key_facts FROM call WHERE id = $1";
const VOR_121_SEKUNDEN_BEAUFTRAGT_SQL = `UPDATE call
  SET started_at = to_char(now() AT TIME ZONE 'UTC' - interval '121 seconds', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE id = $1`;

const FAELLE = [
  {
    name: "läuft der Server weiter, wird gewählt",
    lage: {},
    ausgang: "gestartet",
    spur: ["leitung-belegt", "start-vermerkt", "gewaehlt", "zeitgrenzen-gestellt"],
  },
  {
    name: "ein wartender Anruf geht zurück in die Warteschlange, ohne Wahl, ohne Ende und ohne eine Leitung zu belegen",
    lage: { abschaltend: () => true },
    ausgang: "auftrag-zurueck",
    spur: [],
  },
  {
    name: "hat der Kunde den Anruf abgebrochen, geht er nicht zurück in die Warteschlange",
    lage: { abschaltend: () => true, anruf: { status: "cancelled" } },
    ausgang: "abgesperrt",
    spur: [],
  },
  {
    name: "beginnt das Abschalten erst, wenn der Anruf seine Leitung schon hat, wird er noch hier gewählt",
    lage: { abschaltend: (spur) => spur.includes("leitung-belegt") },
    ausgang: "gestartet",
    spur: ["leitung-belegt", "start-vermerkt", "gewaehlt", "zeitgrenzen-gestellt"],
  },
  {
    name: "OUTBOUND_FROZEN geht dem Abschalten vor",
    lage: { abschaltend: () => true, eingefroren: () => true },
    ausgang: "abgesperrt",
    spur: ["beendet:outbound-frozen"],
  },
  {
    name: "wurde der Start schon versucht, sieht Hermes nur beim Anbieter nach und wählt nie neu",
    lage: { abschaltend: () => true, startVersuchtVorS: 0 },
    ausgang: "offen",
    spur: ["beim-anbieter-nachgesehen"],
  },
];

for (const { name, lage, ausgang, spur } of FAELLE)
  test(`Anrufstart beim Abschalten des Servers: ${name}`, async () => {
    const anrufstart = anrufstartOhneDatenbank(lage);
    assert.equal(await anrufstart.fuehreAus(), ausgang);
    assert.deepEqual(anrufstart.spur, spur);
  });

async function mitWartendemAnrufAufA(t, lauf, { zusatzEnv = {}, auftrag = {} } = {}) {
  const attrappe = await starteAttrappe();
  t.after(() => attrappe.close());
  const vorspann = vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "abschalten" });
  const env = { ...vorspann, SHUTDOWN_DRAIN_TIMEOUT_MS: SERVER_FRIST_MS, QUEUE_BACKEND: "pgboss", ...zusatzEnv };
  await mitZweiHermesAufPostgres(t, { env }, async ({ a, b, starte, sql, aenderungen }) => {
    await b.stop();
    await sql(AENDERUNGEN_DER_WARTESCHLANGE_MELDEN_SQL);
    const bis = (bedingung) => warteBis(t, { quellen: [aenderungen, attrappe.ereignisse, a.ereignisse] }, bedingung);
    for (let index = 0; index < EL_PLAETZE; index += 1) await sql(PLATZ_SQL, [`voll_${index}`, `t_voll_${index}`]);
    const antwort = await rufeAnMit(a, { to: ZIEL, ...auftrag });
    assert.equal(antwort.status, HTTP_OK);
    const { callId } = await antwort.json();
    await bis(async () => (await sql(JOB_SQL)).rows[0]?.state === "active");
    const beendeA = () => {
      const beendet = new Promise((fertig) => a.child.once("exit", fertig));
      a.child.kill("SIGTERM");
      return beendet;
    };
    await lauf({
      a,
      callId,
      attrappe,
      starte,
      sql,
      bis,
      beendeA,
      wahlen: () => attrappe.pfade.filter((pfad) => pfad === WAHL_PFAD).length,
      anruf: async (callId) => (await sql(ANRUF_SQL, [callId])).rows[0],
      auftragBeendet: () => bis(async () => (await sql(JOB_SQL)).rows.every(({ state }) => AUFTRAG_BEENDET.includes(state))),
    });
  });
}

const gewaehltOderBeendet = ({ status, call_control_id: leitung }) => leitung !== null || status !== "active";

test("Wird der Server beendet, auf dem ein Anruf wartet, waehlt ein anderer Server ihn genau einmal, sobald eine Leitung frei ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemAnrufAufA(t, async ({ callId, starte, sql, bis, beendeA, wahlen, anruf, auftragBeendet }) => {
    assert.equal(await beendeA(), EXIT_OK, "der beendete Server haelt seine Frist zum Abschalten ein");
    assert.equal(wahlen(), 0);
    await starte();
    await sql(PLAETZE_LEEREN_SQL);
    await bis(async () => gewaehltOderBeendet(await anruf(callId)));
    assert.deepEqual(await anruf(callId), { status: "active", failure_reason: null, call_control_id: `cc_callee_${callId}` });
    await auftragBeendet();
    assert.equal(wahlen(), 1);
    assert.equal((await sql(ABLAGE_SQL)).rows[0].anzahl, 0, "die Uebergabe ist kein gescheiterter Auftrag");
  });
});

test("Wird der Server beendet, waehrend der Anbieter die Wahl noch nicht beantwortet hat, laeuft der Anruf weiter und wird kein zweites Mal gewaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemAnrufAufA(t, async ({ a, callId, attrappe, starte, sql, bis, beendeA, wahlen, anruf, auftragBeendet }) => {
    const wahl = attrappe.halteZurueck((pfad) => pfad === WAHL_PFAD);
    t.after(wahl.gibFrei);
    await sql(PLAETZE_LEEREN_SQL);
    await bis(async () => wahl.angekommen.length === 1);
    const beendet = beendeA();
    await bis(async () => a.stdout.includes("[shutdown] Signal SIGTERM"));
    wahl.gibFrei();
    assert.equal(await beendet, EXIT_OK);
    await starte();
    await auftragBeendet();
    assert.equal(wahlen(), 1);
    assert.deepEqual(await anruf(callId), { status: "active", failure_reason: null, call_control_id: `cc_callee_${callId}` });
  });
});

test("Ein uebergebener Anruf wartet nicht von vorn: 121 Sekunden nach dem Auftrag des Kunden endet er auf dem neuen Server ohne Wahl", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemAnrufAufA(t, async ({ callId, starte, sql, bis, beendeA, wahlen, anruf }) => {
    await beendeA();
    await sql(VOR_121_SEKUNDEN_BEAUFTRAGT_SQL, [callId]);
    await starte();
    await bis(async () => gewaehltOderBeendet(await anruf(callId)));
    assert.deepEqual(await anruf(callId), { status: "failed", failure_reason: "at-capacity:queue-timeout", call_control_id: null });
    assert.equal(wahlen(), 0);
  });
});

test("Sind ausgehende Anrufe auf dem uebernehmenden Server gestoppt, waehlt er den uebergebenen Anruf trotz freier Leitung nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemAnrufAufA(t, async ({ callId, starte, sql, bis, beendeA, wahlen, anruf }) => {
    await beendeA();
    await sql(PLAETZE_LEEREN_SQL);
    await starte({ OUTBOUND_FROZEN: "true" });
    await bis(async () => gewaehltOderBeendet(await anruf(callId)));
    assert.deepEqual(await anruf(callId), { status: "failed", failure_reason: "not-placed:outbound-frozen", call_control_id: null });
    assert.equal(wahlen(), 0);
  });
});

test("Bricht der Kunde den Anruf nach dem Ende seines Servers ab, wird er auch bei freier Leitung nicht mehr gewaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemAnrufAufA(t, async ({ callId, starte, sql, beendeA, wahlen, anruf, auftragBeendet }) => {
    await beendeA();
    const neuer = await starte();
    const abbruch = await abrufMitFrist(`${neuer.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
    assert.equal(abbruch.status, HTTP_OK);
    await sql(PLAETZE_LEEREN_SQL);
    await auftragBeendet();
    assert.equal((await anruf(callId)).status, "cancelled");
    assert.equal(wahlen(), 0);
  });
});

test("Beantwortet der Kunde die offene Frage seines wartenden Anrufs erst nach dem Ende des Servers, nimmt der neue Server die Antwort an und sie steht im Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemAnrufAufA(
    t,
    async ({ callId, starte, sql, beendeA, wahlen }) => {
      await beendeA();
      const neuer = await starte();
      const antwort = await abrufMitFrist(`${neuer.localUrl}/api/calls/${callId}/consult/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_id: "c0", answers: ["Donnerstag 10 Uhr"] }),
      });
      const { error, merged_facts: uebernommen } = await antwort.json();
      assert.deepEqual({ status: antwort.status, error, uebernommen }, { status: HTTP_OK, error: undefined, uebernommen: 1 });
      assert.deepEqual((await sql(KEY_FACTS_SQL, [callId])).rows[0].key_facts, ["Donnerstag 10 Uhr"]);
      assert.equal(wahlen(), 0, "die Antwort kam vor der Wahl");
    },
    { zusatzEnv: CONSULT_ON, auftrag: { context: { open_questions: ["Welcher Termin passt?"] } } },
  );
});
