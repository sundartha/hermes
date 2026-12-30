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
const SPEICHERN_FEHLER = "Speichern der Konversations-ID abgelehnt";
const ID_SCHREIBEN = /elevenlabs_conversation_id\s*=\s*(\$3|EXCLUDED|COALESCE\(call\.elevenlabs_conversation_id,\s*EXCLUDED)/;
const istAbfrageFristSetzen = (text, params) =>
  text.includes("INSERT INTO anruf_frist") && `${text} ${JSON.stringify(params ?? [])}`.includes("abfrage");
const ZEILE_SQL = `SELECT c.status, c.answered_at, c.elevenlabs_conversation_id AS id, f.faellig_um AS abfrage_um
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'abfrage' WHERE c.id = $1`;

async function zeileLesen(db, sql, callId) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  return (await db.query(sql, [callId])).rows;
}

function nenntDieNichtGespeicherteKennung(meldungen, { callId, fehlertext }) {
  const passend = meldungen.filter((meldung) => [callId, KONVERSATION, fehlertext].every((teil) => meldung.includes(teil)));
  assert.equal(passend.length, 1, `genau eine Zeile nennt Anruf, Gespraechskennung und Fehler:\n${meldungen.join("\n")}`);
  assert.doesNotMatch(meldungen.join("\n"), /Flush/, "gescheitert ist das Speichern der Kennung, kein gemeinsames Schreiben");
}

const naechsterDurchlauf = () => new Promise((fertig) => setImmediate(fertig));

async function bremse(schritte) {
  for (let schritt = 0; schritt < schritte; schritt += 1) await naechsterDurchlauf();
}

const unbeobachtet = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

function beobachteteDatenbank(db, { bremsSchritte, ablehnen }) {
  const beobachtung = { gebremst: 0, abgelehnt: 0, idBeiAbfrageFrist: undefined };
  const query = async (text, params) => {
    if (ID_SCHREIBEN.test(text)) {
      beobachtung.gebremst += 1;
      await bremse(bremsSchritte);
      if (ablehnen && beobachtung.abgelehnt === 0) {
        beobachtung.abgelehnt += 1;
        throw new Error(SPEICHERN_FEHLER);
      }
    }
    if (istAbfrageFristSetzen(text, params)) {
      const { rows } = await db.query("SELECT elevenlabs_conversation_id AS id FROM call WHERE id = $1", [params[1]]);
      beobachtung.idBeiAbfrageFrist = rows[0]?.id ?? null;
    }
    return db.query(text, params);
  };
  return { beobachtung, runner: { withClient: (fn) => fn({ query, exec: (sql) => db.exec(sql) }) } };
}

async function neuerAufbau({ bremsSchritte = BREMS_SCHRITTE, ablehnen = false } = {}) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await makePgStore(unbeobachtet(db)).init();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [MANDANT]);
  const { beobachtung, runner } = beobachteteDatenbank(db, { bremsSchritte, ablehnen });
  const pgStore = makePgStore(runner);
  await pgStore.init();
  const call = pgStore.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: MANDANT });
  await pgStore.persistCall(call.id);
  const marker = makePostgresAnrufstartMarker(runner);
  await marker.setze({ callId: call.id, tenantId: MANDANT, jetztIso: new Date(VERSUCHT_MS).toISOString() });
  const fristen = makePostgresFristen(runner);
  const store = {
    ...pgStore,
    anrufstartMarker: marker,
    setzeAbfrageFrist: (anfrage) => pgStore.schreibeJeAnruf(anfrage.callId, () => fristen.setzeAbfrage(anfrage)),
  };
  return { db, store, call, beobachtung };
}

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

test("h5493 K1: bei verzoegertem Speichern steht die Konversations-ID schon in der Zeile, wenn die Abfrage-Frist des Abgleich-Anrufs gesetzt wird; answeredAt setzt der Start nicht", async () => {
  const { db, store, call, beobachtung } = await neuerAufbau();
  const { ausgang } = await gleicheAb({ store, call });
  assert.equal(ausgang, "abgeglichen");
  assert.ok(beobachtung.gebremst > 0, "die Bremse hat das Speichern der ID verzoegert");
  assert.equal(beobachtung.idBeiAbfrageFrist, KONVERSATION);
  const [zeile] = await zeileLesen(db, ZEILE_SQL, call.id);
  assert.equal(zeile.status, "active");
  assert.equal(zeile.id, KONVERSATION);
  assert.equal(zeile.answered_at, null, "der Start bei ElevenLabs setzt answeredAt nicht, das Abheben zaehlt nur aus call.answered");
});

test("h5493 K2: scheitert das Speichern der ID, nennt das Protokoll Anruf, Gespraechskennung und Fehler, der Anruf bleibt aktiv ohne answeredAt und die Abfrage-Frist ist gesetzt", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { db, store, call, beobachtung } = await neuerAufbau({ bremsSchritte: 0, ablehnen: true });
  const { ausgang } = await gleicheAb({ store, call });
  assert.equal(ausgang, "abgeglichen");
  assert.equal(beobachtung.abgelehnt, 1);
  nenntDieNichtGespeicherteKennung(meldungen, { callId: call.id, fehlertext: SPEICHERN_FEHLER });
  const [zeile] = await zeileLesen(db, ZEILE_SQL, call.id);
  assert.equal(zeile.status, "active");
  assert.equal(zeile.answered_at, null, "der Start bei ElevenLabs setzt answeredAt nicht, das Abheben zaehlt nur aus call.answered");
  assert.ok(zeile.abfrage_um);
});

test("h5493 K3: laeuft die Max-Dauer eines Abgleich-Anrufs nach verzoegertem Speichern ab, findet die Kappung die Konversation conv_x und beendet sie", async () => {
  const { db, store, call } = await neuerAufbau();
  await gleicheAb({ store, call });
  const anderer = makePgStore(unbeobachtet(db));
  await anderer.init();
  const fristen = makePostgresFristen(unbeobachtet(db));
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

test("6759: lehnt die Zeile das Schreiben der Konversations-ID ab, nennt das Protokoll Anruf, Gespraechskennung und Fehlertext und der Anruf bleibt aktiv ohne answeredAt", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { db, store, call } = await neuerAufbau({ bremsSchritte: 0 });
  const abgelehnt = {
    ...store,
    recordElevenlabsConversationId: async () => {
      throw new Error("Zeile lehnt die ID ab");
    },
  };
  const { ausgang } = await gleicheAb({ store: abgelehnt, call });
  assert.equal(ausgang, "abgeglichen");
  nenntDieNichtGespeicherteKennung(meldungen, { callId: call.id, fehlertext: "Zeile lehnt die ID ab" });
  const [zeile] = await zeileLesen(db, ZEILE_SQL, call.id);
  assert.equal(zeile.status, "active");
  assert.equal(zeile.answered_at, null, "der Start bei ElevenLabs setzt answeredAt nicht, das Abheben zaehlt nur aus call.answered");
});
