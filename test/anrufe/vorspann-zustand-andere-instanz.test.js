import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { calleeVon, elVon } from "./el-bein-attrappe.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVERFEHLER = 500;
const SCHON_BEENDET = { errors: [{ code: "90018", title: "Call has already ended" }] };
const AUDIO = Buffer.alloc(200_000, 0xab);
const ZIEL_PRAEFIX = "+49151123990";
const ZIEL_STELLEN = 2;
const AUFTRAG = "Termin am Donnerstag vereinbaren";
const ZUSTAND_FEHLT = "rueckfall grund=zustand_fehlt";
const NICHT_ABGESPIELT = "rueckfall grund=vorspann_nicht_abgespielt";
const FRISTEN_UMGEBUNG = { VORSPANN_WIEDERGABE_FRIST_MS: "100000", EL_BRIDGE_START_DEADLINE_MS: "120000", FRISTEN_TAKT_MS: "200" };
const STATUS_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const BEINE_SQL = "SELECT call_control_id, el_call_control_id FROM call WHERE id = $1";
const ZEILE_SQL = "SELECT callee_id, abgehoben, stand, aufgelegt FROM vorspann_zustand WHERE call_id = $1";
const ANRUF_AN_SQL = "SELECT id FROM call WHERE to_e164 = $1";
const ZUSTAND_AN_SQL = "SELECT v.call_id, v.callee_id FROM vorspann_zustand v JOIN call c ON c.id = v.call_id WHERE c.to_e164 = $1";
const LEITUNGSPLATZ_SQL = "SELECT 1 FROM leitungsplatz WHERE call_id = $1";
const FRIST_JETZT_FAELLIG_SQL = "UPDATE anruf_frist SET faellig_um = now() - interval '1 second' WHERE call_id = $1 AND art = $2";
const FRIST_OHNE_ZEILE_SQL = `INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um)
  SELECT id, 'wiedergabe', tenant_id, now() - interval '1 second' FROM call WHERE id = $1`;
const FRIST_BEARBEITET_SQL = "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'wiedergabe' AND versuche >= 1";
const FRISTEN_SQL = `SELECT (EXTRACT(EPOCH FROM (el_bein.faellig_um - wiedergabe.faellig_um)) * 1000)::int AS abstand_ms,
  wiedergabe.faellig_um > now() + interval '90 seconds' AS wiedergabe_weit,
  wiedergabe.faellig_um < now() + interval '110 seconds' AS wiedergabe_nah
  FROM anruf_frist wiedergabe JOIN anruf_frist el_bein USING (call_id)
  WHERE call_id = $1 AND wiedergabe.art = 'wiedergabe' AND el_bein.art = 'elBein'`;
const FRISTEN_SPERRE_FUNKTION_SQL = `CREATE FUNCTION test_el_frist_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'el frist schreiben gesperrt'; END $$`;
const fristenSperreSql = (callId) => `CREATE TRIGGER test_el_frist_scheitert BEFORE INSERT OR UPDATE ON anruf_frist
  FOR EACH ROW WHEN (NEW.art = 'elBein' AND NEW.call_id = '${callId}') EXECUTE FUNCTION test_el_frist_scheitert()`;
const FRISTEN_SPERRE_WEG_SQL = "DROP FUNCTION IF EXISTS test_el_frist_scheitert() CASCADE";
const BEIN_BEFEHL = /^\/v2\/calls\/([^/]+)\/actions\/(playback_start|hangup)$/;

let zielNummer = 0;
const neuesZiel = () => `${ZIEL_PRAEFIX}${String((zielNummer += 1)).padStart(ZIEL_STELLEN, "0")}`;

function gewaehltesBein(roh) {
  const befehl = JSON.parse(roh).command_id.replace(/^vorspann-/, "");
  return befehl.endsWith("-el") ? elVon(befehl.replace(/-el$/, "")) : calleeVon(befehl);
}

async function leseRumpf(anfrage) {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
}

async function starteAnbieter() {
  const wiedergaben = [];
  const auflegen = [];
  const beendet = new Set();
  const verhalten = { beiWahl: null, auflegenScheitert: false };
  const json = (antwort, status, inhalt) => {
    antwort.writeHead(status, { "content-type": "application/json" });
    antwort.end(JSON.stringify(inhalt));
  };
  const attrappe = await starteAttrappe(async (anfrage, antwort) => {
    const roh = await leseRumpf(anfrage);
    if (anfrage.url.startsWith("/v1/text-to-speech/")) {
      antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return antwort.end(AUDIO);
    }
    if (anfrage.url === "/v2/calls") {
      await verhalten.beiWahl;
      return json(antwort, HTTP_OK, { data: { call_control_id: gewaehltesBein(roh) } });
    }
    const [, bein, befehl] = BEIN_BEFEHL.exec(anfrage.url) ?? [];
    if (befehl === "playback_start") wiedergaben.push({ bein, ...JSON.parse(roh) });
    if (befehl === "hangup") auflegen.push(bein);
    if (befehl === "hangup" && beendet.has(bein)) return json(antwort, HTTP_NICHT_VERARBEITBAR, SCHON_BEENDET);
    if (befehl === "hangup" && verhalten.auflegenScheitert) return json(antwort, HTTP_SERVERFEHLER, {});
    return json(antwort, HTTP_OK, { data: { sid: "v3:andere", result: "ok" } });
  });
  return {
    attrappe,
    verhalten,
    beendet,
    wiedergabenVon: (callId) => wiedergaben.filter(({ bein }) => bein === calleeVon(callId)),
    aufgelegtVon: (callId) => auflegen.filter((bein) => [calleeVon(callId), elVon(callId)].includes(bein)),
  };
}

const platziere = (srv, ziel) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ziel, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
  });

function werkzeugFuer(paar, t) {
  const { sql, signer, anbieter, instanzen } = paar;
  const quellen = [paar.aenderungen, anbieter.attrappe.ereignisse, ...instanzen.map((srv) => srv.ereignisse)];
  const sobald = (bedingung) => warteBis(t, { quellen }, bedingung);
  const eineZeile = async (text, callId) => (await sql(text, [callId])).rows[0];

  function ereignis(srv, callId, { art, bein = calleeVon(callId), status = "completed", kennung = "" }) {
    const rumpf = JSON.stringify({
      data: { id: `evt-${art}-${bein}-${kennung}`, event_type: art, payload: { call_control_id: bein, status } },
    });
    const zeitstempel = String(nowSeconds());
    return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
      body: rumpf,
    });
  }

  async function fristLaeuftAb(callId, art) {
    const { rowCount } = await sql(FRIST_JETZT_FAELLIG_SQL, [callId, art]);
    assert.equal(rowCount, 1, `fuer den Anruf steht keine Frist ${art}`);
  }

  const melde = async (srv, callId, angaben) => assert.equal((await ereignis(srv, callId, angaben)).status, HTTP_OK);

  async function legtAuf(callId, bein) {
    anbieter.beendet.add(bein);
    await melde(paar.b, callId, { art: "call.hangup", bein });
  }

  async function beendeAnruf(callId) {
    if (anbieter.wiedergabenVon(callId).length > 0) await sobald(async () => (await eineZeile(BEINE_SQL, callId)).el_call_control_id);
    await legtAuf(callId, calleeVon(callId));
    if ((await eineZeile(BEINE_SQL, callId)).el_call_control_id) {
      await sobald(() => anbieter.aufgelegtVon(callId).includes(elVon(callId)));
      await legtAuf(callId, elVon(callId));
    }
    await sobald(async () => !(await eineZeile(LEITUNGSPLATZ_SQL, callId)));
  }

  async function anrufUeber(srv) {
    const ziel = neuesZiel();
    const antwort = await platziere(srv, ziel);
    assert.equal(antwort.status, HTTP_OK, `der Anruf wurde nicht angenommen: ${await antwort.text()}`);
    const { rows } = await sql(ANRUF_AN_SQL, [ziel]);
    assert.equal(rows.length, 1);
    const [{ id: callId }] = rows;
    t.after(() => beendeAnruf(callId));
    await sobald(async () => (await eineZeile(BEINE_SQL, callId)).call_control_id);
    return callId;
  }

  async function abgehobenUeber(srv) {
    const callId = await anrufUeber(srv);
    await melde(srv, callId, { art: "call.answered" });
    await sobald(() => anbieter.wiedergabenVon(callId).length === 1);
    await sobald(async () => (await eineZeile(BEINE_SQL, callId)).el_call_control_id === elVon(callId));
    return callId;
  }

  function zeilenMit(marke, callId) {
    const zeilen = instanzen.flatMap((srv) => srv.stdout.split("\n"));
    return zeilen.filter((zeile) => zeile.includes(marke) && zeile.includes(callId)).length;
  }

  async function endetMitGrund(callId, grund) {
    await sobald(() => new Set(anbieter.aufgelegtVon(callId)).size === 2);
    await sobald(async () => (await eineZeile(STATUS_SQL, callId)).failure_reason === grund);
    assert.equal(zeilenMit(`rueckfall grund=${grund}`, callId), 1);
    assert.equal(zeilenMit(ZUSTAND_FEHLT, callId), 0);
  }

  return { sobald, eineZeile, melde, fristLaeuftAb, beendeAnruf, anrufUeber, abgehobenUeber, zeilenMit, endetMitGrund };
}

async function beendeInstanz(srv) {
  const beendet = new Promise((fertig) => srv.child.once("exit", fertig));
  srv.child.kill("SIGTERM");
  await beendet;
}

async function mitPaar(t, lauf) {
  const signer = makeTelnyxSigner();
  const anbieter = await starteAnbieter();
  t.after(() => anbieter.attrappe.close());
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_API_BASE: anbieter.attrappe.url,
    TELNYX_API_BASE: anbieter.attrappe.url,
    ...FRISTEN_UMGEBUNG,
  };
  await mitZweiHermesAufPostgres(t, { env }, ({ a, b, starte, sql, aenderungen }) => {
    const instanzen = [a, b];
    const starteWeitere = async () => {
      const weitere = await starte();
      instanzen.push(weitere);
      return weitere;
    };
    return lauf({ a, b, starteWeitere, instanzen, sql, aenderungen, signer, anbieter });
  });
}

const FAELLE = {
  "Landet das Abheben auf Instanz B, obwohl A den Anruf aufgebaut hat, spielt B den Vorspann ab und der Anruf bleibt aktiv": async (t, paar) => {
    const { sobald, eineZeile, melde, anrufUeber, zeilenMit } = werkzeugFuer(paar, t);
    const callId = await anrufUeber(paar.a);
    await melde(paar.b, callId, { art: "call.answered" });
    await sobald(() => paar.anbieter.wiedergabenVon(callId).length >= 1);
    const [wiedergabe] = paar.anbieter.wiedergabenVon(callId);
    const { token } = await eineZeile("SELECT token FROM vorspann_zustand WHERE call_id = $1", callId);
    assert.match(wiedergabe.audio_url, new RegExp(`^https://instanz-\\d+\\.agent\\.test/voice/tts/${token}$`));
    assert.deepEqual(await eineZeile(STATUS_SQL, callId), { status: "active", failure_reason: null });
    assert.equal(zeilenMit(ZUSTAND_FEHLT, callId), 0);
    assert.deepEqual(paar.anbieter.aufgelegtVon(callId), []);
  },

  "Trifft dasselbe Abheben gleichzeitig auf beiden Instanzen ein, startet die Wiedergabe genau einmal": async (t, paar) => {
    const { sobald, eineZeile, melde, anrufUeber, zeilenMit } = werkzeugFuer(paar, t);
    const callId = await anrufUeber(paar.a);
    await Promise.all([
      melde(paar.a, callId, { art: "call.answered", kennung: "a" }),
      melde(paar.b, callId, { art: "call.answered", kennung: "b" }),
    ]);
    await sobald(() => zeilenMit("[vorspann] verarbeitet", callId) === 2);
    assert.equal(paar.anbieter.wiedergabenVon(callId).length, 1);
    assert.equal(zeilenMit("playback_start", callId), 1);
    assert.equal((await eineZeile(ZEILE_SQL, callId)).abgehoben, true);
  },

  "Das Abheben vor dem Eintragen der Bein-Kennung geht nicht verloren und ist kein fehlender Zustand": async (t, paar) => {
    const { sobald, eineZeile, melde, beendeAnruf, zeilenMit } = werkzeugFuer(paar, t);
    const { verhalten } = paar.anbieter;
    let wahlFreigeben;
    verhalten.beiWahl = new Promise((fertig) => (wahlFreigeben = fertig));
    const ziel = neuesZiel();
    const start = platziere(paar.a, ziel);
    t.after(async () => {
      wahlFreigeben();
      verhalten.beiWahl = null;
      await start;
      const { rows } = await paar.sql(ANRUF_AN_SQL, [ziel]);
      for (const { id } of rows) await beendeAnruf(id);
    });
    const zustand = await sobald(async () => (await paar.sql(ZUSTAND_AN_SQL, [ziel])).rows[0]);
    const { call_id: callId } = zustand;
    assert.equal(zustand.callee_id, null);
    await melde(paar.b, callId, { art: "call.answered" });
    await sobald(() => paar.anbieter.wiedergabenVon(callId).length === 1);
    wahlFreigeben();
    assert.equal((await start).status, HTTP_OK);
    assert.equal((await eineZeile(ZEILE_SQL, callId)).callee_id, calleeVon(callId));
    assert.equal(zeilenMit(ZUSTAND_FEHLT, callId), 0);
    assert.deepEqual(paar.anbieter.aufgelegtVon(callId), []);
  },

  "Bricht B den Vorspann ab, steht der Abbruch samt aufgelegtem Bein in der Zeile und A sieht ihn": async (t, paar) => {
    const { sobald, eineZeile, melde, anrufUeber } = werkzeugFuer(paar, t);
    const callId = await anrufUeber(paar.a);
    await melde(paar.b, callId, { art: "call.answered" });
    await sobald(() => paar.anbieter.wiedergabenVon(callId).length >= 1);
    await melde(paar.b, callId, { art: "call.playback.ended", status: "ok" });
    const zeile = await sobald(async () => {
      const gelesen = await eineZeile(ZEILE_SQL, callId);
      return gelesen?.aufgelegt.includes(calleeVon(callId)) && gelesen;
    });
    assert.deepEqual(Object.keys(zeile.stand).sort(), ["ABGEBROCHEN", "ABGEHOBEN"]);
    await sobald(() => paar.anbieter.aufgelegtVon(callId).includes(calleeVon(callId)));
  },

  "Gelingt das Auflegen eines Beins nicht, bleibt es in der Zeile als aufgelegt beansprucht, weil der Auflegevermerk die Wiederholung uebernimmt": async (t, paar) => {
    const { sobald, eineZeile, melde, anrufUeber, zeilenMit } = werkzeugFuer(paar, t);
    const { verhalten } = paar.anbieter;
    t.after(() => (verhalten.auflegenScheitert = false));
    verhalten.auflegenScheitert = true;
    const callId = await anrufUeber(paar.a);
    await melde(paar.b, callId, { art: "call.answered" });
    await sobald(() => paar.anbieter.wiedergabenVon(callId).length >= 1);
    await melde(paar.b, callId, { art: "call.playback.ended", status: "ok" });
    await sobald(() => paar.anbieter.aufgelegtVon(callId).includes(calleeVon(callId)));
    await sobald(() => zeilenMit("[el-vorspann] auflegen fehlgeschlagen", callId) >= 1);
    const zeile = await eineZeile(ZEILE_SQL, callId);
    assert.ok("ABGEBROCHEN" in zeile.stand);
    assert.ok(zeile.aufgelegt.includes(calleeVon(callId)));
  },

  "Ist die Zeile beim Ablauf der Wiedergabefrist verschwunden, wirft die Frist nichts und tut nichts": async (t, paar) => {
    const { sobald, eineZeile, abgehobenUeber, fristLaeuftAb, zeilenMit } = werkzeugFuer(paar, t);
    const unbehandelteVorher = zeilenMit("[guard] unhandledRejection", "");
    const ohneZeile = await abgehobenUeber(paar.a);
    await paar.sql("DELETE FROM vorspann_zustand WHERE call_id = $1", [ohneZeile]);
    const mitZeile = await abgehobenUeber(paar.a);
    await paar.sql(FRIST_OHNE_ZEILE_SQL, [ohneZeile]);
    await sobald(() => eineZeile(FRIST_BEARBEITET_SQL, ohneZeile));
    await fristLaeuftAb(mitZeile, "wiedergabe");
    await sobald(() => zeilenMit(NICHT_ABGESPIELT, mitZeile) >= 1);
    assert.equal(zeilenMit("[guard] unhandledRejection", ""), unbehandelteVorher);
    assert.equal(zeilenMit("Vorspann-Frist behandeln fehlgeschlagen", ohneZeile), 0);
    assert.equal(zeilenMit(NICHT_ABGESPIELT, ohneZeile), 0);
    assert.deepEqual(paar.anbieter.aufgelegtVon(ohneZeile), []);
    assert.equal((await eineZeile(STATUS_SQL, ohneZeile)).status, "active");
  },

  "5928-4b K7: nach dem Abheben stehen Wiedergabe- und EL-Bein-Frist in der Zeile, je mit ihrer eigenen Dauer ab jetzt": async (t, paar) => {
    const { abgehobenUeber } = werkzeugFuer(paar, t);
    const callId = await abgehobenUeber(paar.a);
    const { rows } = await paar.sql(FRISTEN_SQL, [callId]);
    assert.deepEqual(rows, [{ abstand_ms: 20000, wiedergabe_weit: true, wiedergabe_nah: true }]);
  },

  "5928-4b K7: scheitert das Schreiben der Fristen, steht der Fehler im Log, das Bein wird aufgelegt und der Satz nicht gestartet": async (t, paar) => {
    const { sobald, melde, anrufUeber, zeilenMit } = werkzeugFuer(paar, t);
    const callId = await anrufUeber(paar.a);
    t.after(() => paar.sql(FRISTEN_SPERRE_WEG_SQL));
    await paar.sql(FRISTEN_SPERRE_FUNKTION_SQL);
    await paar.sql(fristenSperreSql(callId));
    await melde(paar.a, callId, { art: "call.answered" });
    await sobald(() => zeilenMit("[el-vorspann] frist fehlgeschlagen", callId) >= 1);
    await sobald(() => paar.anbieter.aufgelegtVon(callId).length >= 1);
    assert.deepEqual(paar.anbieter.aufgelegtVon(callId), [calleeVon(callId)]);
    assert.deepEqual(paar.anbieter.wiedergabenVon(callId), []);
  },

  "5928-4b K7: kommt nach dem Abheben auf A kein Wiedergabe-Ende und ist A beendet, legt B beide Beine auf und vermerkt vorspann_nicht_abgespielt": async (t, paar) => {
    const { abgehobenUeber, fristLaeuftAb, endetMitGrund } = werkzeugFuer(paar, t);
    const callId = await abgehobenUeber(paar.a);
    await beendeInstanz(paar.a);
    await fristLaeuftAb(callId, "wiedergabe");
    await endetMitGrund(callId, "vorspann_nicht_abgespielt");
    assert.equal(paar.anbieter.aufgelegtVon(callId).length, 2);
  },

  "5928-4b K7: kommt nach dem Wiedergabe-Ende auf B kein EL-Bein und ist A beendet, legt B beide Beine auf und vermerkt el_frist": async (t, paar) => {
    const a = await paar.starteWeitere();
    const { sobald, eineZeile, melde, abgehobenUeber, fristLaeuftAb, endetMitGrund } = werkzeugFuer(paar, t);
    const callId = await abgehobenUeber(a);
    await melde(paar.b, callId, { art: "call.playback.ended" });
    await sobald(async () => "WIEDERGABE" in (await eineZeile(ZEILE_SQL, callId)).stand);
    await beendeInstanz(a);
    await fristLaeuftAb(callId, "elBein");
    await endetMitGrund(callId, "el_frist");
  },
};

test("Vorspann-Ereignisse und Fristen auf zwei Instanzen mit gemeinsamer Datenbank", GRENZE, async (t) => {
  if (!postgresVorhanden()) return;
  await mitPaar(t, async (paar) => {
    for (const [name, fall] of Object.entries(FAELLE)) await t.test(name, GRENZE, (unterfall) => fall(unterfall, paar));
  });
});
