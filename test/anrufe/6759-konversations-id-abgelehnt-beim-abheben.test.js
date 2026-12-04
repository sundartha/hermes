import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { makePostgresAnrufstartMarker, makePostgresFristen } from "../../src/store.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { withFetch } from "../helpers.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANT = "t_6759_kunde";
const ZIEL = "+4915112340061";
const ABSENDER = "+4930555000061";
const KONVERSATION = "conv_6759";
const GEHEIMNIS = "6759-werkzeug-geheimnis";
const HTTP_OK = 200;
const HTTP_UNPROCESSABLE = 422;
const MS_JE_SEKUNDE = 1000;
const VERSUCHT_MS = Date.parse("2026-11-17T10:00:00.000Z");
const ZEILEN_SCHREIBEN = "UPDATE call SET elevenlabs_conversation_id = $3";
const SPEICHERN_FEHLER = "Zeile der Konversations-ID abgelehnt 6759";
const ZEILE_SQL = "SELECT status, answered_at, elevenlabs_conversation_id AS id, frist_abfrage_at FROM call WHERE id = $1";

async function aufbau() {
  const db = await pgliteAlsRolleOhneSuperuser();
  const roh = { withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }) };
  await makePgStore(roh).init();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [MANDANT]);
  let abgelehnt = 0;
  const runner = {
    withClient: (fn) =>
      fn({
        query: async (text, params) => {
          if (String(text).includes(ZEILEN_SCHREIBEN)) {
            abgelehnt += 1;
            throw new Error(SPEICHERN_FEHLER);
          }
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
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
    setzeAbfrageFrist: async (anfrage) => {
      await pgStore.drainFlushes();
      return fristen.setzeAbfrage(anfrage);
    },
  };
  return { db, store, call, abgelehnt: () => abgelehnt };
}

const gespraech = () => ({
  conversation_initiation_client_data: {
    dynamic_variables: { callee: ZIEL, tenant_token: createHmac("sha256", GEHEIMNIS).update(`v1:${MANDANT}`).digest("hex") },
  },
});

const anbieter = async (url, init) => {
  const antwort = (daten) => ({ ok: true, status: HTTP_OK, json: async () => daten });
  if (init.method === "DELETE") return antwort({});
  if (String(url).includes("?")) return antwort({ conversations: [{ conversation_id: KONVERSATION }], has_more: false });
  if (String(url).endsWith(KONVERSATION)) return antwort(gespraech());
  return { ok: false, status: HTTP_UNPROCESSABLE };
};

test("6759 K6: lehnt die Datenbank die Konversations-ID beim Abheben ab, steht der Fehler im Protokoll und der Anruf hebt mit Abfrage-Frist ab", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { db, store, call, abgelehnt } = await aufbau();
  const ausgehend = elevenlabsOutbound().makeElevenLabsOutbound({
    store,
    config: withConfigNamespaces({
      elevenLabsOutbound: { apiKey: "test-key", apiBase: "https://el.test", resultPollMs: 5 },
      elevenLabsToolToken: GEHEIMNIS,
    }),
    terminateAndBillCall: async ({ persistEnd }) => persistEnd(),
    billThunk: () => () => {},
    finishCall: () => {},
  });
  const auftrag = ausgehend.macheAnrufstartAuftrag({
    store,
    starte: async () => assert.fail("der Abgleich waehlt nicht"),
    sperren: { eingefroren: () => false, pausiert: () => false, abgebrochen: () => false },
    beendeOhneWahl: async () => {},
    armeTimer: () => {},
    jetztMs: () => VERSUCHT_MS + MS_JE_SEKUNDE,
  });
  assert.equal(await withFetch(anbieter, () => auftrag({ payload: { callId: call.id } })), "abgeglichen");
  assert.equal(abgelehnt(), 1);
  assert.ok(meldungen.includes(`[pg] Flush fehlgeschlagen: ${SPEICHERN_FEHLER}`), meldungen.join("\n"));
  const [zeile] = (await db.query(ZEILE_SQL, [call.id])).rows;
  assert.equal(zeile.status, "active");
  assert.ok(zeile.answered_at);
  assert.ok(zeile.frist_abfrage_at);
});
