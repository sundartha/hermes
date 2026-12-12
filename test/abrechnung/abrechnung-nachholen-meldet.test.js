import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { TELNYX_GAP10_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { WEBHOOK_ZUSTELLUNG_SECRET, mitDatenbankVorDemStart } from "../anrufe/zwei-instanzen-postgres.js";
import { zahlungsUmgebung } from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ANRUF = "call_nachholenmeldet7807";
const CALLEE_BEIN = "cc_callee_nachholenmeldet7807";
const EL_BEIN = "cc_el_nachholenmeldet7807";
const EINMAL = 1;
const TARIF_CENTS = 7;
const EINE_MINUTE = 1;
const GESCHEITERTE_NACHHOL_TAKTE = 3;
const TAKTE_BIS_NACHGEHOLT = 10;
const TAKT_MS = 200;
const NACHHOLEN_LOG = "[billing] nachholen:";
const TAKT_MELDUNG = "[test-takt] lauf=";
const TAKT_VORLADEN = [
  "const echt = globalThis.setInterval;",
  "let laeufe = 0;",
  "globalThis.setInterval = (funktion, ms, ...rest) => {",
  `  if (ms !== ${TAKT_MS}) return echt(funktion, ms, ...rest);`,
  "  return echt((...args) => {",
  "    const ergebnis = funktion(...args);",
  `    setImmediate(() => { laeufe += 1; console.log("${TAKT_MELDUNG}" + laeufe); });`,
  "    return ergebnis;",
  "  }, ms, ...rest);",
  "};",
].join("\n");

const SEGMENT_SQL =
  "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, $3, $4, now()::text)";
const BRUECKE_SQL =
  "UPDATE call SET call_control_id = $2, el_call_control_id = $3, bridged_at = now() WHERE id = $1";
const ANRUF_STAND_SQL = "SELECT status, billed_at AS abgerechnet FROM call WHERE id = $1";
const KOSTEN_SQL = "SELECT round(cost_eur * 100)::int AS cent FROM usage WHERE tenant_id = $1";
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";

const SPERRE_ENDE_ANLEGEN = `CREATE FUNCTION test_speicher_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.status = 'active' AND NEW.status IS DISTINCT FROM OLD.status) OR NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'speicher gesperrt';
  END IF;
  RETURN NEW;
END $$`;
const SPERRE_ENDE_ANHAENGEN =
  "CREATE TRIGGER test_speicher_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION test_speicher_gesperrt()";
const SPERRE_ENTFERNEN = `DROP TRIGGER IF EXISTS test_speicher_gesperrt ON call;
  DROP FUNCTION IF EXISTS test_speicher_gesperrt()`;

const abrechnungLog = (callId) => `[terminateAndBillCall] Settlement fehlgeschlagen (call=${callId}):`;
const vorkommen = (text, teil) => text.split(teil).length - EINMAL;
const zeilenMit = (text, teile) => text.split("\n").filter((zeile) => teile.every((teil) => zeile.includes(teil)));

function starteTelnyxAttrappe() {
  return starteAttrappe((anfrage, antwort) => {
    anfrage.resume();
    anfrage.on("end", () => {
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      antwort.end(JSON.stringify({ data: { result: "ok" } }));
    });
  });
}

function signiertesAuflegen(signer, callId) {
  const rumpf = JSON.stringify({
    data: { id: `evt-${callId}`, event_type: "call.hangup", payload: { call_control_id: CALLEE_BEIN } },
  });
  const zeitstempel = String(nowSeconds());
  return {
    pfad: `/voice/vorspann?callId=${callId}`,
    optionen: {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
        "telnyx-timestamp": zeitstempel,
      },
      body: rumpf,
    },
  };
}

async function gebrueckterAnruf(sql, callId) {
  await sql(SEGMENT_SQL, [callId, BOOTSTRAP_TENANT_ID, "caller", "Ich moechte einen Termin"]);
  await sql(SEGMENT_SQL, [callId, BOOTSTRAP_TENANT_ID, "agent", "Gern, wann passt es Ihnen?"]);
  await sql(BRUECKE_SQL, [callId, CALLEE_BEIN, EL_BEIN]);
}

async function mitNachholAufbau(t, lauf) {
  const telnyx = await starteTelnyxAttrappe();
  t.after(() => telnyx.close());
  const env = zahlungsUmgebung({
    TELNYX_API_BASE: telnyx.url,
    TELNYX_API_KEY: TELNYX_GAP10_SCHLUESSEL,
    WEBHOOK_ZUSTELLUNG_SECRET,
    VOICE_TARIFF_DOMESTIC_CENTS: String(TARIF_CENTS),
    VOICE_TARIFF_DEFAULT_CENTS: String(TARIF_CENTS),
    FRISTEN_TAKT_MS: String(TAKT_MS),
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(TAKT_VORLADEN)}`,
  });
  await mitDatenbankVorDemStart(t, { anrufe: [ANRUF], env, aenderungen: true }, async ({ sql, signer, starte, aenderungen }) => {
    await gebrueckterAnruf(sql, ANRUF);
    const erste = async (text, werte) => (await sql(text, werte)).rows[0];
    await lauf({
      sql,
      starte,
      stand: () => erste(ANRUF_STAND_SQL, [ANRUF]),
      kosten: async () => (await erste(KOSTEN_SQL, [BOOTSTRAP_TENANT_ID]))?.cent ?? 0,
      minuten: async () => (await sql(MINUTEN_SQL, [ANRUF])).rows.map((zeile) => zeile.minuten),
      auflegen: async (instanz) => {
        const { pfad, optionen } = signiertesAuflegen(signer, ANRUF);
        return (await abrufMitFrist(`${instanz.localUrl}${pfad}`, optionen)).status;
      },
      warte: (instanz, bedingung) => warteBis(t, { quellen: [aenderungen, telnyx.ereignisse, instanz.ereignisse] }, bedingung),
    });
  });
}

async function weitereTakte(lage, instanz, { anzahl, fertig = async () => false }) {
  const ziel = vorkommen(instanz.stdout, TAKT_MELDUNG) + anzahl;
  await lage.warte(instanz, async () => (await fertig()) || vorkommen(instanz.stdout, TAKT_MELDUNG) >= ziel);
}

test("7807-K1: scheitert das Speichern des Endes über drei Nachhol-Takte, steht genau eine Zeile [billing] nachholen: mit dem Anruf im Log; danach wird genau einmal gebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitNachholAufbau(t, async (lage) => {
    const a = await lage.starte();
    const vorher = await lage.kosten();
    await lage.sql(SPERRE_ENDE_ANLEGEN);
    await lage.sql(SPERRE_ENDE_ANHAENGEN);
    try {
      assert.equal(await lage.auflegen(a), HTTP_OK);
      await lage.warte(a, () => a.stdout.includes(abrechnungLog(ANRUF)));
      await weitereTakte(lage, a, { anzahl: GESCHEITERTE_NACHHOL_TAKTE });
      assert.equal((await lage.stand()).status, "active", "das Ende ist weiter nicht gespeichert");
      assert.equal(
        zeilenMit(a.stdout, [NACHHOLEN_LOG, ANRUF]).length,
        EINMAL,
        "das gescheiterte Nachholen steht genau einmal als Zeile [billing] nachholen: mit der Anrufkennung im Log",
      );
    } finally {
      await lage.sql(SPERRE_ENTFERNEN);
    }
    await weitereTakte(lage, a, { anzahl: TAKTE_BIS_NACHGEHOLT, fertig: async () => Boolean((await lage.stand()).abgerechnet) });
    assert.ok((await lage.stand()).abgerechnet, "nach Ende der Störung ist der Anruf ohne Neustart abgerechnet");
    assert.equal((await lage.kosten()) - vorher, TARIF_CENTS, "genau 7 Cent gebucht");
    assert.deepEqual(await lage.minuten(), [EINE_MINUTE], "genau ein Ereignis voice_minute mit einer Minute");
  });
});
