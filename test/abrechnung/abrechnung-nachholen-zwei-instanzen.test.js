import assert from "node:assert/strict";
import { test } from "node:test";

import pg from "pg";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { TELNYX_GAP10_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { WEBHOOK_ZUSTELLUNG_SECRET, mitDatenbankVorDemStart } from "../anrufe/zwei-instanzen-postgres.js";
import { zahlungsUmgebung } from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ANRUF = "call_nachholen7775";
const CALLEE_BEIN = "cc_callee_nachholen7775";
const EL_BEIN = "cc_el_nachholen7775";
const EINMAL = 1;
const NIE = 0;
const ZWEI_INSTANZEN = 2;
const TARIF_CENTS = 7;
const KEINE_CENT = 0;
const EINE_MINUTE = 1;
const TAKTE_BIS_NACHGEHOLT = 10;
const TAKT_MS = 200;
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
const ANRUF_STAND_SQL = "SELECT status, ended_at AS ende, billed_at AS abgerechnet FROM call WHERE id = $1";
const KOSTEN_SQL = "SELECT round(cost_eur * 100)::int AS cent FROM usage WHERE tenant_id = $1";
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'INSERT INTO usage_event%'`;
const EREIGNISSE_ANHALTEN_SQL = "BEGIN; LOCK TABLE usage_event IN SHARE MODE";
const ALTBESTAND_ENDE_SQL = `UPDATE call SET status = 'completed',
  ended_at = to_char((answered_at::timestamptz + interval '30 seconds') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  WHERE id = $1`;

const SPERRE_ABRECHNUNG_ANLEGEN = `CREATE FUNCTION test_speicher_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'call' THEN
    IF to_jsonb(NEW) -> 'billed_at' IS NOT DISTINCT FROM to_jsonb(OLD) -> 'billed_at'
      AND to_jsonb(NEW) -> 'estimated_cost_cents' IS NOT DISTINCT FROM to_jsonb(OLD) -> 'estimated_cost_cents' THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'speicher gesperrt';
END $$`;
const SPERRE_ABRECHNUNG_ANHAENGEN = `CREATE TRIGGER test_speicher_gesperrt BEFORE INSERT OR UPDATE OR DELETE ON usage FOR EACH ROW EXECUTE FUNCTION test_speicher_gesperrt();
  CREATE TRIGGER test_speicher_gesperrt BEFORE UPDATE OR DELETE ON usage_event FOR EACH ROW EXECUTE FUNCTION test_speicher_gesperrt();
  CREATE TRIGGER test_speicher_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION test_speicher_gesperrt()`;
const SPERRE_ENDE_ANLEGEN = `CREATE FUNCTION test_speicher_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.status = 'active' AND NEW.status IS DISTINCT FROM OLD.status) OR NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'speicher gesperrt';
  END IF;
  RETURN NEW;
END $$`;
const SPERRE_ENDE_ANHAENGEN =
  "CREATE TRIGGER test_speicher_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION test_speicher_gesperrt()";
const SPERRE_ENTFERNEN = `DROP TRIGGER IF EXISTS test_speicher_gesperrt ON usage;
  DROP TRIGGER IF EXISTS test_speicher_gesperrt ON usage_event;
  DROP TRIGGER IF EXISTS test_speicher_gesperrt ON call;
  DROP FUNCTION IF EXISTS test_speicher_gesperrt()`;

const abrechnungLog = (callId) => `[terminateAndBillCall] Settlement fehlgeschlagen (call=${callId}):`;
const ALTER_ABRECHNUNG_LOG = "[billing] settle:";
const vorkommen = (text, teil) => text.split(teil).length - EINMAL;

async function eigeneAdresse(sql) {
  const { name } = (await sql("SELECT current_database() AS name")).rows[0];
  const adresse = new URL(process.env[POSTGRES_VARIABLE]);
  adresse.pathname = `/${name}`;
  return adresse.href;
}

async function eigeneVerbindung(sql) {
  const verbindung = new pg.Client({ connectionString: await eigeneAdresse(sql) });
  await verbindung.connect();
  return verbindung;
}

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
    const sperren = await sperrAenderungen(t, await eigeneAdresse(sql));
    const lage = {
      sql,
      starte,
      stand: () => erste(ANRUF_STAND_SQL, [ANRUF]),
      kosten: async () => (await erste(KOSTEN_SQL, [BOOTSTRAP_TENANT_ID]))?.cent ?? 0,
      minuten: async () => (await sql(MINUTEN_SQL, [ANRUF])).rows.map((zeile) => zeile.minuten),
      auflegen: async (instanz) => {
        const { pfad, optionen } = signiertesAuflegen(signer, ANRUF);
        return (await abrufMitFrist(`${instanz.localUrl}${pfad}`, optionen)).status;
      },
      warte: (instanzen, bedingung) =>
        warteBis(t, { quellen: [aenderungen, sperren, telnyx.ereignisse, ...instanzen.map((instanz) => instanz.ereignisse)] }, async () => {
          await sperren.lesen();
          return bedingung();
        }),
    };
    await lauf(lage);
  });
}

async function abgerechnetOderTakteVorbei(lage, instanz) {
  const ziel = vorkommen(instanz.stdout, TAKT_MELDUNG) + TAKTE_BIS_NACHGEHOLT;
  await lage.warte([instanz], async () => Boolean((await lage.stand()).abgerechnet) || vorkommen(instanz.stdout, TAKT_MELDUNG) >= ziel);
}

async function auflegenBeiGesperrterAbrechnung(lage) {
  const a = await lage.starte();
  const vorher = await lage.kosten();
  await lage.sql(SPERRE_ABRECHNUNG_ANLEGEN);
  await lage.sql(SPERRE_ABRECHNUNG_ANHAENGEN);
  assert.equal(await lage.auflegen(a), HTTP_OK);
  await lage.warte([a], async () => {
    const gescheitert = a.stdout.includes(abrechnungLog(ANRUF)) || a.stdout.includes(ALTER_ABRECHNUNG_LOG);
    return gescheitert && (await lage.stand()).status !== "active";
  });
  assert.equal(vorkommen(a.stdout, abrechnungLog(ANRUF)), EINMAL, "die gescheiterte Abrechnung steht genau einmal als [terminateAndBillCall]-Zeile im Log");
  assert.equal(vorkommen(a.stdout, ALTER_ABRECHNUNG_LOG), NIE, "keine Zeile [billing] settle: mehr");
  assert.equal((await lage.stand()).abgerechnet, null);
  return { a, vorher };
}

test("7775-K4: startet Hermes neu, bevor das Nachholen lief, bucht der Start den Anruf genau einmal mit einer Minute und ohne Cent-Schätzung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitNachholAufbau(t, async (lage) => {
    const { a, vorher } = await auflegenBeiGesperrterAbrechnung(lage);
    await a.stop();
    await lage.sql(SPERRE_ENTFERNEN);
    const neu = await lage.starte();
    await abgerechnetOderTakteVorbei(lage, neu);
    assert.ok((await lage.stand()).abgerechnet, "nach dem Start ist der Anruf abgerechnet");
    assert.equal((await lage.kosten()) - vorher, KEINE_CENT, "keine Cent-Schätzung beim Nachbuchen");
    assert.deepEqual(await lage.minuten(), [EINE_MINUTE]);
  });
});

test("7775-K5/K3: holen zwei Instanzen denselben Anruf gleichzeitig nach, wird er genau einmal gebucht, auch über einen Neustart", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitNachholAufbau(t, async (lage) => {
    await lage.sql(ALTBESTAND_ENDE_SQL, [ANRUF]);
    const vorher = await lage.kosten();
    let hoechstensWartend = NIE;
    const wartende = async () => {
      const { rows } = await lage.sql(WARTENDE_SQL);
      hoechstensWartend = Math.max(hoechstensWartend, rows[0].anzahl);
      return rows[0].anzahl;
    };
    const sperre = await eigeneVerbindung(lage.sql);
    let a;
    let b;
    try {
      await sperre.query(EREIGNISSE_ANHALTEN_SQL);
      [a, b] = await Promise.all([lage.starte(), lage.starte()]);
      const takte = vorkommen(a.stdout, TAKT_MELDUNG) + TAKTE_BIS_NACHGEHOLT;
      await lage.warte([a, b], async () => (await wartende()) >= ZWEI_INSTANZEN || vorkommen(a.stdout, TAKT_MELDUNG) >= takte);
      assert.ok(hoechstensWartend >= ZWEI_INSTANZEN, `beide Instanzen buchen den Altbestand gleichzeitig nach (wartend: ${hoechstensWartend})`);
      await sperre.query("COMMIT");
      await lage.warte([a, b], async () => (await wartende()) === NIE && Boolean((await lage.stand()).abgerechnet));
    } finally {
      await sperre.query("ROLLBACK").catch(() => {});
      await sperre.end();
    }
    assert.equal((await lage.kosten()) - vorher, KEINE_CENT, "keine Cent-Schätzung, auch nicht doppelt");
    assert.deepEqual(await lage.minuten(), [EINE_MINUTE], "genau ein Nutzungsereignis voice_minute");
    await Promise.all([a.stop(), b.stop()]);
    const neu = await lage.starte();
    const takte = vorkommen(neu.stdout, TAKT_MELDUNG) + TAKTE_BIS_NACHGEHOLT;
    await lage.warte([neu], () => vorkommen(neu.stdout, TAKT_MELDUNG) >= takte);
    assert.equal((await lage.kosten()) - vorher, KEINE_CENT, "auch nach dem Neustart keine Cent-Schätzung");
    assert.deepEqual(await lage.minuten(), [EINE_MINUTE]);
  });
});

test("7775-K8: scheitert beim Auflegen nur das Speichern des Endes, wird nichts als abgerechnet markiert; nach dem Ende wird genau eine Minute gebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitNachholAufbau(t, async (lage) => {
    const a = await lage.starte();
    const vorher = await lage.kosten();
    await lage.sql(SPERRE_ENDE_ANLEGEN);
    await lage.sql(SPERRE_ENDE_ANHAENGEN);
    try {
      assert.equal(await lage.auflegen(a), HTTP_OK);
      await lage.warte([a], async () => a.stdout.includes(abrechnungLog(ANRUF)) || Boolean((await lage.stand()).abgerechnet));
      const stand = await lage.stand();
      assert.equal(stand.status, "active", "das Ende ist nicht gespeichert");
      assert.equal(stand.abgerechnet, null, "ohne gespeichertes Ende wird der abgehobene Anruf nicht als abgerechnet markiert");
      assert.equal(await lage.kosten(), vorher);
    } finally {
      await lage.sql(SPERRE_ENTFERNEN);
    }
    await abgerechnetOderTakteVorbei(lage, a);
    const stand = await lage.stand();
    assert.ok(stand.abgerechnet, "nach dem gespeicherten Ende ist der Anruf abgerechnet");
    assert.notEqual(stand.status, "active");
    assert.equal((await lage.kosten()) - vorher, KEINE_CENT, "keine Cent-Schätzung beim Nachbuchen");
    assert.deepEqual(await lage.minuten(), [EINE_MINUTE], "das Ereignis voice_minute trägt eine Minute, nicht 0");
  });
});
