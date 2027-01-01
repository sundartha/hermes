import assert from "node:assert/strict";
import { test } from "node:test";

import pg from "pg";

import { LOGIN_SUB, starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const GEHEIMNIS = "frist-speicherfehler-werkzeug-geheimnis";
const KONVERSATION = "conv_frist_speicherfehler";
const EL_PLAETZE = 4;
const ZIEL_ABGEHOBEN = "+4917312345701";
const ZIEL_ABGEGLICHEN = "+4917312345702";
const ZIEL_GESCHEITERT = "+4917312345703";
const ABSENDER = "+4930555000703";
const VERBINDUNG_WEG = "Datenbank kurz nicht erreichbar";

process.env.ELEVENLABS_TOOL_TOKEN = GEHEIMNIS;
process.env.ELEVENLABS_RESULT_POLL_MS = "60000";

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "", vorspannWahlAbgelehnt: true });
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const { mandantZuAnmeldungIn } = await import("../helpers/mandant-zu-anmeldung.js");

const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, true)";
const ANRUF_SQL = "SELECT id, tenant_id, status, call_control_id FROM call WHERE to_e164 = $1";
const FRIST_SQL = "SELECT faellig_um FROM anruf_frist WHERE call_id = $1 AND art = $2";
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $1, now() + interval '1 hour')`;
const START_SCHON_VERSUCHT_SQL = `CREATE FUNCTION start_schon_versucht() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    INSERT INTO anrufstart_marker (call_id, tenant_id, versucht_at) VALUES (NEW.id, NEW.tenant_id, now());
    RETURN NULL;
  END $$;
  CREATE TRIGGER start_schon_versucht AFTER INSERT ON call
  FOR EACH ROW WHEN (NEW.to_e164 = '${ZIEL_ABGEGLICHEN}') EXECUTE FUNCTION start_schon_versucht();`;

const beinVon = (befehl) => `cc_${befehl}`;
const json = (daten) => new Response(JSON.stringify(daten), { status: HTTP_OK, headers: { "content-type": "application/json" } });

function anbieterNachstellen(t, { gespraech, liste, ereignisse }) {
  const bisher = globalThis.fetch;
  const anbieter = { aufgelegt: [], gewaehlt: [] };
  globalThis.fetch = async (url, optionen = {}) => {
    const { host, pathname, search } = new URL(String(url));
    if (host.startsWith("telnyx.")) {
      if (pathname === "/v2/calls") {
        const befehl = JSON.parse(optionen.body).command_id;
        anbieter.gewaehlt.push(befehl);
        ereignisse.emit("aenderung", "anbieter");
        return json({ data: { call_control_id: beinVon(befehl), result: "ok" } });
      }
      if (pathname.endsWith("/actions/hangup")) anbieter.aufgelegt.push(pathname);
      ereignisse.emit("aenderung", "anbieter");
      return json({ data: { result: "ok" } });
    }
    if (host.startsWith("elevenlabs.") && pathname.startsWith("/v1/convai/conversations"))
      return json(search ? await liste() : gespraech());
    return bisher(url, optionen);
  };
  t.after(() => (globalThis.fetch = bisher));
  return anbieter;
}

async function andererAnrufScheitertAmSpeicher(tenantId) {
  const verbinden = pg.Pool.prototype.connect;
  pg.Pool.prototype.connect = async () => {
    throw new Error(VERBINDUNG_WEG);
  };
  try {
    const anderer = speicher.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL_GESCHEITERT, goal: "Termin", tenantId });
    await assert.rejects(speicher.persistCall(anderer.id), "Vorbedingung: der andere Anruf lässt sich nicht speichern");
  } finally {
    pg.Pool.prototype.connect = verbinden;
  }
}

async function rufeAn(hermes, ziel) {
  const antwort = await hermes.anfrage("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to: ziel, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Vorbedingung: der Anruf wird angenommen: ${text}`);
  return zeileZu(hermes, ziel);
}

async function zeileZu({ db }, ziel) {
  const mandant = await mandantZuAnmeldungIn(speicher)(LOGIN_SUB);
  return db.transaction(async (transaktion) => {
    await transaktion.query(MANDANT_SETZEN_SQL, [mandant]);
    const { rows } = await transaktion.query(ANRUF_SQL, [ziel]);
    return rows[0];
  });
}

async function fristVon({ db }, callId, art) {
  const mandant = await mandantZuAnmeldungIn(speicher)(LOGIN_SUB);
  return db.transaction(async (transaktion) => {
    await transaktion.query(MANDANT_SETZEN_SQL, [mandant]);
    const { rows } = await transaktion.query(FRIST_SQL, [callId, art]);
    return rows[0]?.faellig_um;
  });
}

const hebeAb = (hermes, callId) =>
  hermes.anfrage(`/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { id: `evt-${callId}`, event_type: "call.answered", payload: { call_control_id: beinVon(`vorspann-${callId}`) } } }),
  });

async function angemeldetesHermes() {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  await hermes.betreiberDarfAnrufen();
  return hermes;
}

test("Konnte ein anderer Anruf kurz nicht gespeichert werden, wird ein klingelnder Anruf nach dem Abheben nicht aufgelegt und hat seine Höchstdauer", ZEITGRENZE, async (t) => {
  const hermes = await angemeldetesHermes();
  const anbieter = anbieterNachstellen(t, { ereignisse: hermes.ereignisse });
  const { id: callId, tenant_id: tenantId } = await rufeAn(hermes, ZIEL_ABGEHOBEN);
  await hermes.warteBis(t, async () => (await zeileZu(hermes, ZIEL_ABGEHOBEN)).call_control_id);

  await andererAnrufScheitertAmSpeicher(tenantId);
  assert.equal((await hebeAb(hermes, callId)).status, HTTP_OK);
  await hermes.warteBis(t, () => anbieter.aufgelegt.length > 0 || anbieter.gewaehlt.includes(`vorspann-${callId}-el`));

  assert.deepEqual(anbieter.aufgelegt, [], "Hermes legt das gerade angenommene Gespräch auf, obwohl die Datenbank wieder erreichbar ist");
  assert.ok(await fristVon(hermes, callId, "hoechstdauer"), "die Höchstdauer des abgehobenen Anrufs steht in der Datenbank");
  assert.equal((await zeileZu(hermes, ZIEL_ABGEHOBEN)).status, "active");
});

test("Konnte ein anderer Anruf kurz nicht gespeichert werden, holt Hermes das Ergebnis eines danach gestarteten Gesprächs trotzdem ab", ZEITGRENZE, async (t) => {
  const hermes = await angemeldetesHermes();
  const meldungen = [];
  const fehlerAusgabe = console.error;
  t.mock.method(console, "error", (...teile) => {
    meldungen.push(teile.join(" "));
    fehlerAusgabe(...teile);
    hermes.ereignisse.emit("aenderung", "protokoll");
  });
  let mandant;
  const abgleichLaeuft = Promise.withResolvers();
  const stoerungVorbei = Promise.withResolvers();
  anbieterNachstellen(t, {
    ereignisse: hermes.ereignisse,
    liste: async () => {
      abgleichLaeuft.resolve();
      await stoerungVorbei.promise;
      return { conversations: [{ conversation_id: KONVERSATION }], has_more: false };
    },
    gespraech: () => ({
      conversation_initiation_client_data: {
        dynamic_variables: { callee: ZIEL_ABGEGLICHEN, tenant_token: mandantenTokenFuer({ geheimnis: GEHEIMNIS, mandant }) },
      },
    }),
  });
  await hermes.db.exec(START_SCHON_VERSUCHT_SQL);
  for (let platz = 0; platz < EL_PLAETZE; platz += 1) await hermes.db.query(PLATZ_SQL, [`voll_${platz}`]);
  const { id: callId, tenant_id: tenantId } = await rufeAn(hermes, ZIEL_ABGEGLICHEN);
  mandant = tenantId;

  await abgleichLaeuft.promise;
  await andererAnrufScheitertAmSpeicher(tenantId);
  stoerungVorbei.resolve();
  const fristGescheitert = () => meldungen.some((meldung) => meldung.includes(callId) && meldung.includes(VERBINDUNG_WEG));
  await hermes.warteBis(t, async () => fristGescheitert() || (await fristVon(hermes, callId, "abfrage")));

  assert.ok(await fristVon(hermes, callId, "abfrage"), `die Abfrage-Frist des gestarteten Gesprächs fehlt:\n${meldungen.join("\n")}`);
  assert.equal((await zeileZu(hermes, ZIEL_ABGEGLICHEN)).status, "active");
});
