import assert from "node:assert/strict";
import { test } from "node:test";

import { beendeAnruf, erzeugeTexte, makeFristenLauf } from "../../src/anrufe/eingang.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { makePostgresAnrufstartMarker, makePostgresFristen } from "../../src/store/eingang.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { withFetch } from "../helpers.js";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANT = "t_h5493_kunde";
const ZIEL = "+4915112340093";
const ABSENDER = "+4930555000493";
const KONVERSATION = "conv_x";
const GEHEIMNIS = "h5493-werkzeug-geheimnis";
const HTTP_OK = 200;
const HTTP_UNPROCESSABLE = 422;
const MS_JE_SEKUNDE = 1000;
const VERSUCHT_MS = Date.parse("2026-11-17T10:00:00.000Z");
const BREMS_SCHRITTE = 200;
const ZEILE_SQL = `SELECT c.status, c.answered_at, c.elevenlabs_conversation_id AS id, f.faellig_um AS abfrage_um
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'abfrage' WHERE c.id = $1`;

async function zeileLesen(db, sql, callId) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  return (await db.query(sql, [callId])).rows;
}

const naechsterDurchlauf = () => new Promise((fertig) => setImmediate(fertig));

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const ID_BEI_ABFRAGE_FRIST_MERKEN = `CREATE TABLE id_bei_abfrage_frist (konversation text);
  CREATE FUNCTION id_bei_abfrage_frist_merken() RETURNS trigger AS $$ BEGIN
    INSERT INTO id_bei_abfrage_frist SELECT elevenlabs_conversation_id FROM call WHERE id = NEW.call_id;
    RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER id_bei_abfrage_frist_merken AFTER INSERT ON anruf_frist FOR EACH ROW
    WHEN (NEW.art = 'abfrage') EXECUTE FUNCTION id_bei_abfrage_frist_merken()`;

async function neuerAufbau(speichereId = verzoegertSpeichern) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const pgStore = makePgStore(runner);
  await pgStore.init();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [MANDANT]);
  const call = pgStore.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: MANDANT });
  await pgStore.persistCall(call.id);
  const marker = makePostgresAnrufstartMarker(runner);
  await marker.setze({ callId: call.id, tenantId: MANDANT, jetztIso: new Date(VERSUCHT_MS).toISOString() });
  const fristen = makePostgresFristen(runner);
  const store = {
    ...pgStore,
    recordElevenlabsConversationId: speichereId(pgStore),
    anrufstartMarker: marker,
    setzeAbfrageFrist: (anfrage) => pgStore.schreibeJeAnruf(anfrage.callId, () => fristen.setzeAbfrage(anfrage)),
  };
  return { db, store, call };
}

const verzoegertSpeichern = (pgStore) => async (callId, konversation) => {
  for (let schritt = 0; schritt < BREMS_SCHRITTE; schritt += 1) await naechsterDurchlauf();
  return pgStore.recordElevenlabsConversationId(callId, konversation);
};

const speichernAblehnen = () => async () => {
  throw new Error("Zeile lehnt die ID ab");
};

const mitKonfiguration = () =>
  withConfigNamespaces({
    elevenLabsOutbound: { apiKey: "test-key", apiBase: "https://el.test", resultPollMs: 5 },
    elevenLabsToolToken: GEHEIMNIS,
  });

const baueAusgehend = (store) =>
  elevenlabsOutbound().makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: mitKonfiguration(),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: async ({ persistEnd }) => persistEnd(),
    billThunk: () => () => {},
    finishCall: () => {},
  });

const anbieter = (anfragen) => async (url, init) => {
  anfragen.push(`${init.method} ${url}`);
  const antwort = (daten) => ({ ok: true, status: HTTP_OK, json: async () => daten });
  if (init.method === "DELETE") return antwort({});
  if (String(url).includes("?")) return antwort({ conversations: [{ conversation_id: KONVERSATION }], has_more: false });
  if (String(url).endsWith(KONVERSATION)) return antwort(gespraech());
  return { ok: false, status: HTTP_UNPROCESSABLE };
};

const gespraech = () => ({
  conversation_initiation_client_data: {
    dynamic_variables: { callee: ZIEL, tenant_token: mandantenTokenFuer({ geheimnis: GEHEIMNIS, mandant: MANDANT }) },
  },
});

async function gleicheAb({ store, call }) {
  const auftrag = baueAusgehend(store).macheAnrufstartAuftrag({
    store,
    starte: async () => assert.fail("der Abgleich waehlt nicht"),
    sperren: { eingefroren: () => false, pausiert: () => false, abgebrochen: () => false },
    beendeOhneWahl: async () => {},
    armeTimer: () => {},
    jetztMs: () => VERSUCHT_MS + MS_JE_SEKUNDE,
  });
  const anfragen = [];
  const ausgang = await withFetch(anbieter(anfragen), () => auftrag({ payload: { callId: call.id } }));
  return { ausgang, anfragen };
}

test("h5493 K1: wird das Speichern der Konversations-ID langsam, steht sie trotzdem schon am Anruf, wenn Hermes den ersten Abruf einplant; als abgehoben gilt er dadurch nicht", async () => {
  const { db, store, call } = await neuerAufbau();
  await db.exec(ID_BEI_ABFRAGE_FRIST_MERKEN);
  const { ausgang } = await gleicheAb({ store, call });
  assert.equal(ausgang, "abgeglichen");
  assert.deepEqual((await db.query("SELECT konversation FROM id_bei_abfrage_frist")).rows, [{ konversation: KONVERSATION }]);
  const [zeile] = await zeileLesen(db, ZEILE_SQL, call.id);
  assert.equal(zeile.status, "active");
  assert.equal(zeile.id, KONVERSATION);
  assert.equal(zeile.answered_at, null);
});

test("h5493 K3: laeuft die Max-Dauer eines Abgleich-Anrufs nach verzoegertem Speichern ab, findet die Kappung die Konversation conv_x und beendet sie", async () => {
  const { db, store, call } = await neuerAufbau();
  await gleicheAb({ store, call });
  const anderer = makePgStore(runnerFuer(db));
  await anderer.init();
  const fristen = makePostgresFristen(runnerFuer(db));
  await fristen.setzeHoechstdauer({ callId: call.id, tenantId: MANDANT, faelligAt: new Date(VERSUCHT_MS).toISOString() });
  const anfragen = [];
  const beende = async (angehoben) => {
    assert.equal(angehoben.elevenlabsConversationId, KONVERSATION);
    await withFetch(anbieter(anfragen), () => baueAusgehend(anderer).endActiveCall(angehoben.id));
    await anderer.setCallEndedAt(angehoben.id, "completed", new Date(VERSUCHT_MS).toISOString());
  };
  const lauf = makeFristenLauf({
    store: { ...anderer, faelligeFristen: fristen.faellige },
    beende,
    limitJeMandant: 5,
    leaseMs: MS_JE_SEKUNDE,
  });
  assert.deepEqual(await lauf.takt(), { beendet: 1, offen: 0, gelesen: true });
  assert.ok(anfragen.includes(`DELETE https://el.test/v1/convai/conversations/${KONVERSATION}`), anfragen.join("\n"));
  const [zeile] = await zeileLesen(db, "SELECT status FROM call WHERE id = $1", call.id);
  assert.notEqual(zeile.status, "active");
});

test("6759: laesst sich die Konversations-ID nicht speichern, laeuft der Anruf weiter, gilt nicht als abgehoben, und der erste Abruf ist eingeplant", async () => {
  const { db, store, call } = await neuerAufbau(speichernAblehnen);
  const { ausgang } = await gleicheAb({ store, call });
  assert.equal(ausgang, "abgeglichen");
  const [zeile] = await zeileLesen(db, ZEILE_SQL, call.id);
  assert.equal(zeile.id, null, "das Speichern der ID wurde abgelehnt");
  assert.equal(zeile.status, "active");
  assert.equal(zeile.answered_at, null);
  assert.ok(zeile.abfrage_um, "der erste Abruf ist eingeplant");
});
