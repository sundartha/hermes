import assert from "node:assert/strict";
import { mock, test } from "node:test";

import express from "express";

import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { config } from "../../src/config.ts";
import { makeFristenLauf } from "../../src/telephony/fristen-lauf.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { skriptLaufGegenPglite } from "../gemeinsam/skript-lauf-pg.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const NACHLAUF_SKRIPT = "scripts/kv2-7-nachlauf-phasenschnitt.js";
const MANDANT = "t_kopie_geloescht";
const ZWEITER_MANDANT = "t_kopie_geloescht_zwei";
const NUMMER = "+4915799990081";
const NUMMER_ID = "num_kopie_geloescht";
const ANBIETER_NUMMER_ID = "pnum_kopie_geloescht";
const ZIEL = "+4915799990082";
const STILLGELEGT_AM = "2020-01-01T00:00:00.000Z";
const KULANZ_EIN_TAG_MS = 24 * 60 * 60 * 1000;
const FREIGABE_LAUF = "did-release";
const VERTRAGSENDE_LAUF = "contract-end";
const ABGESCHLOSSEN_AM = "2020-01-02T03:04:05.000Z";
const HALT_GRUND = "active_call_on_number";
const AUDIT_ABGEBROCHEN = "did_release_aborted";
const ANLEGEN_ABGELEHNT = /INSERT INTO call\s*\(/;
const ANRUFER = "+4915799990083";
const KONVERSATION = "conv_kopie_geloescht";
const GEBUNDEN_AM = "2026-01-01T00:00:00.000Z";

function runnerMitAbgelehntemAnlegen(runner) {
  return {
    withClient: (fn) => runner.withClient((client) => fn({
      ...client,
      query: (text, params) => (ANLEGEN_ABGELEHNT.test(String(text)) ? Promise.reject(new Error("Anlegen abgelehnt (Test)")) : client.query(text, params)),
    })),
  };
}

async function mandantMitNummer(store, db, { tenantId, stillgelegt }) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject, suspended_at) VALUES ($1, $2, $1, $3)`, [tenantId, stillgelegt ? "suspended" : "active", stillgelegt ? STILLGELEGT_AM : null]);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
    [NUMMER_ID, tenantId, NUMMER, ANBIETER_NUMMER_ID],
  );
  await store.init();
}

async function mandantAnlegen(store, db, tenantId) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [tenantId]);
  await store.init();
}

async function eigenerLaufenderAnruf(store, { tenantId, from = NUMMER }) {
  const call = store.createCall({ direction: "outbound", from, to: ZIEL, goal: "Test", tenantId, provider: "telnyx" });
  await store.persistCall(call.id);
  return call;
}

async function zeitplaeneAnmelden({ store, runner }) {
  const laeufe = new Map();
  const { zeitplaeneAnmelden: anmelden } = await wireWebLogin({
    app: express(),
    config: { ...webLoginBasisKonfiguration("https://api.workos.test"), provisioning: { releaseGraceMs: KULANZ_EIN_TAG_MS } },
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => laeufe.set(name, lauf) },
  });
  await anmelden();
  return laeufe;
}

function anbieterFreigabenAbfangen(t) {
  const freigaben = [];
  const schluesselVorher = config.telephony.telnyxApiKey;
  config.telephony.telnyxApiKey = TELNYX_RESERVIERUNG_SCHLUESSEL;
  t.after(() => {
    config.telephony.telnyxApiKey = schluesselVorher;
  });
  t.mock.method(globalThis, "fetch", async (adresse, optionen = {}) => {
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (methode === "DELETE" && String(adresse).endsWith(`/${ANBIETER_NUMMER_ID}`)) {
      freigaben.push(ANBIETER_NUMMER_ID);
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${methode} ${String(adresse)})`);
  });
  return freigaben;
}

async function abgebrocheneFreigaben(db, tenantId) {
  const { rows } = await db.query(`SELECT detail FROM audit_log WHERE tenant_id = $1 AND action = $2 ORDER BY id`, [tenantId, AUDIT_ABGEBROCHEN]);
  return rows.map((zeile) => zeile.detail);
}

async function gelatchterElAnruf(db, { tenantId, callId }) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, provider, cost_profile, cost_trued_at)
     VALUES ($1, $2, $3, 'outbound', 'completed', $4, $4, 'telnyx', 'el_convai_sip', $4)`,
    [callId, tenantId, `tok_${callId}`, ABGESCHLOSSEN_AM],
  );
  await db.query(
    `INSERT INTO call_cost_evidence (id, tenant_id, call_id, traeger, reife, betrag_mikro_cents, waehrung, quelle)
     VALUES ($1, $2, $3, 'telnyx_sip', 'belegt', 40100, 'USD', 'sweep_kostenbeleg')`,
    [`cce_${callId}`, tenantId, callId],
  );
}

async function abgleichGeschlossen(db, callId) {
  const { rows } = await db.query(`SELECT cost_trued_at FROM call WHERE id = $1`, [callId]);
  return rows[0].cost_trued_at !== null;
}

test("Kopie gelöscht (1): ein nie geschriebener Anruf wird von keinem Leser geliefert, und der pg-Speicher hat keine Methode getCall", async () => {
  const { runner } = await makePgTestStore();
  const store = makePgStore(runnerMitAbgelehntemAnlegen(runner));
  await store.init();
  const call = store.createCall({ direction: "outbound", from: NUMMER, to: ZIEL, goal: "Test", tenantId: BOOTSTRAP_TENANT_ID });
  await assert.rejects(store.persistCall(call.id));
  assert.equal(await store.leseCall(call.id), null, "leseCall liefert einen nie geschriebenen Anruf nicht");
  assert.equal(await store.leseCallUngebunden(call.id), null, "leseCallUngebunden liefert einen nie geschriebenen Anruf nicht");
  assert.equal(Object.hasOwn(store, "getCall"), false, "der pg-Speicher hat keine Methode getCall mehr, die eine Kopie liefern könnte");
});

test("Kopie gelöscht (2): ein eigener laufender Anruf hält die Nummer bei Freigabe-Lauf und Mandanten-Löschung mit active_call_on_number; nach dem Ende wird sie freigegeben", async (t) => {
  const { store, db, runner } = await makePgTestStore();
  await mandantMitNummer(store, db, { tenantId: MANDANT, stillgelegt: true });
  const call = await eigenerLaufenderAnruf(store, { tenantId: MANDANT });
  const freigaben = anbieterFreigabenAbfangen(t);
  const warnungen = mock.method(console, "warn", () => {});
  t.after(() => warnungen.mock.restore());

  const laeufe = await zeitplaeneAnmelden({ store, runner });
  const warnZeilen = () => warnungen.mock.calls.map((aufruf) => String(aufruf.arguments[0]));
  const haltZeilen = () => warnZeilen().filter((zeile) => zeile.includes(`HOLD number=${NUMMER_ID}`));
  assert.equal(haltZeilen().some((zeile) => zeile.includes(`grund=${HALT_GRUND}`)), true, "der Freigabe-Lauf hält die Nummer mit active_call_on_number");

  await store.setContractEndCleanupPending(MANDANT, { numberReleasePending: true, workosDeletePending: false });
  await laeufe.get(VERTRAGSENDE_LAUF)();
  assert.deepEqual(await abgebrocheneFreigaben(db, MANDANT), [`number=${NUMMER_ID} grund=${HALT_GRUND}`], "die Mandanten-Löschung hält die Nummer mit Audit ABORTED");
  assert.deepEqual(freigaben, [], "solange der Anruf läuft, wird die Nummer beim Anbieter nicht gelöscht");

  await store.endCallRecord(call.id);
  await laeufe.get(FREIGABE_LAUF)();
  assert.deepEqual(freigaben, [ANBIETER_NUMMER_ID], "nach dem Ende des Anrufs wird die Nummer freigegeben");
});

test("Kopie gelöscht (3): das Nachlauf-Skript findet am pg-Speicher nach einem frischen Start gelatchte EL-Anrufe aller Mandanten und öffnet ihren Abgleich dauerhaft", async () => {
  const { store, db, runner } = await makePgTestStore();
  await mandantAnlegen(store, db, ZWEITER_MANDANT);
  const ersterAnruf = "call_kopie_geloescht_gelatcht_eins";
  const zweiterAnruf = "call_kopie_geloescht_gelatcht_zwei";
  await gelatchterElAnruf(db, { tenantId: BOOTSTRAP_TENANT_ID, callId: ersterAnruf });
  await gelatchterElAnruf(db, { tenantId: ZWEITER_MANDANT, callId: zweiterAnruf });

  const lauf = await skriptLaufGegenPglite(db, [NACHLAUF_SKRIPT, "--apply"]);
  assert.equal(lauf.status, 0, lauf.ausgabe);
  const gescannt = Number(/scanned=(\d+)/.exec(lauf.ausgabe)?.[1]);
  assert.equal(gescannt >= 2, true, `das Skript liest die Anrufe beider Mandanten aus der Datenbank (Ausgabe: ${lauf.ausgabe})`);
  assert.equal(lauf.ausgabe.includes(`geoeffnet ${ersterAnruf}`), true, `der gelatchte Anruf des ersten Mandanten ist ein Treffer (Ausgabe: ${lauf.ausgabe})`);
  assert.equal(lauf.ausgabe.includes(`geoeffnet ${zweiterAnruf}`), true, `der gelatchte Anruf des zweiten Mandanten ist ein Treffer (Ausgabe: ${lauf.ausgabe})`);
  assert.equal(await abgleichGeschlossen(db, ersterAnruf), false, "der Abgleich des ersten Anrufs steht danach leer");
  assert.equal(await abgleichGeschlossen(db, zweiterAnruf), false, "der Abgleich des zweiten Anrufs steht danach leer");

  await makePgStore(runner).init();
  assert.equal(await abgleichGeschlossen(db, ersterAnruf), false, "auch nach einem weiteren Start bleibt der Abgleich offen");
  assert.equal(await abgleichGeschlossen(db, zweiterAnruf), false, "auch nach einem weiteren Start bleibt der Abgleich offen");
});

test("Kopie gelöscht (4): der Fristen-Lauf zählt einen eigenen Anruf, dessen Beenden beim Anbieter scheitert, als offen und nach gelungenem Beenden nicht mehr", async () => {
  const { store } = await makePgTestStore();
  const call = await eigenerLaufenderAnruf(store, { tenantId: BOOTSTRAP_TENANT_ID });
  const treffer = { callId: call.id, tenantId: BOOTSTRAP_TENANT_ID, versuche: 0 };
  const anbieter = { beendet: false };
  const lauf = makeFristenLauf({
    store: { ...store, faelligeFristen: async () => [treffer] },
    beende: async (anruf) => {
      if (anbieter.beendet) await store.endCallRecord(anruf.id);
    },
    limitJeMandant: 5,
    leaseMs: 15_000,
  });
  assert.deepEqual(await lauf.takt(), { beendet: 0, offen: 1, gelesen: true }, "scheitert das Beenden beim Anbieter, bleibt der eigene Anruf offen");
  assert.equal(store.anrufHierBewacht(call.id), true);
  anbieter.beendet = true;
  assert.deepEqual(await lauf.takt(), { beendet: 1, offen: 0, gelesen: true }, "nach gelungenem Beenden zählt der Anruf nicht mehr als offen");
  assert.equal(store.anrufHierBewacht(call.id), false);
});

test("Kopie gelöscht (5): eraseTenantData trägt nur die Anrufe des gelöschten Mandanten aus dem Wache-Register aus", async () => {
  const { store, db } = await makePgTestStore();
  await mandantAnlegen(store, db, MANDANT);
  await mandantAnlegen(store, db, ZWEITER_MANDANT);
  const geloescht = await eigenerLaufenderAnruf(store, { tenantId: MANDANT });
  const bleibt = await eigenerLaufenderAnruf(store, { tenantId: ZWEITER_MANDANT });
  await store.eraseTenantData(MANDANT);
  assert.equal(store.anrufHierBewacht(geloescht.id), false, "der Anruf des gelöschten Mandanten ist nicht mehr bewacht");
  assert.equal(store.anrufHierBewacht(bleibt.id), true, "der Anruf eines anderen Mandanten bleibt bewacht");
});

async function bindungInZeile(runner, callId) {
  return runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    const { rows } = await client.query("SELECT elevenlabs_conversation_id, el_bound_at, stream_token FROM call WHERE id = $1", [callId]);
    return { konversation: rows[0].elevenlabs_conversation_id, gebunden: rows[0].el_bound_at?.toISOString() ?? null, streamToken: rows[0].stream_token };
  });
}

async function wartenderEingehenderElAnruf(store) {
  const call = store.createCall({ direction: "inbound", from: ANRUFER, to: NUMMER, tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.recordCostProfile(call.id, KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI);
  await store.markAnswered(call.id);
  return call.id;
}

test("Kopie gelöscht (6): eine frisch gestartete Instanz bindet den wartenden EL-Anruf einer anderen Instanz auf dem übergebenen Stand aus der Datenbank; ohne Stand bindet sie nicht", async () => {
  const { store: a, runner } = await makePgTestStore();
  const callId = await wartenderEingehenderElAnruf(a);
  const b = makePgStore(runner);
  await b.init();

  const ohneStand = b.bindInboundElConversation(callId, { conversationId: KONVERSATION, nowIso: GEBUNDEN_AM });
  assert.equal(ohneStand.bound, false, "ohne übergebenen Stand bindet der pg-Speicher nicht");
  assert.equal(ohneStand.changed, false, "ohne übergebenen Stand ändert der pg-Speicher nichts");
  assert.equal((await bindungInZeile(runner, callId)).konversation, null, "ohne übergebenen Stand bleibt die Zeile ohne Konversation");

  const stand = await b.leseCallUngebunden(callId);
  const bindung = b.bindInboundElConversation(callId, { conversationId: KONVERSATION, nowIso: GEBUNDEN_AM, stand });
  assert.equal(bindung.bound, true, "mit dem Stand aus der Datenbank bindet auch eine Instanz ohne Kopie die Konversation");
  assert.equal(bindung.changed, true, "die erste Bindung ändert den Anruf");
  assert.equal(await bindung.dauerhaft, true, "die Bindung steht dauerhaft in der Zeile");
  const zeile = await bindungInZeile(runner, callId);
  assert.deepEqual({ konversation: zeile.konversation, gebunden: zeile.gebunden }, { konversation: KONVERSATION, gebunden: GEBUNDEN_AM });
  assert.deepEqual({ id: bindung.call.id, streamToken: bindung.call.streamToken }, { id: callId, streamToken: zeile.streamToken }, "die Bindung liefert den vollständigen Anruf der Zeile");
  assert.equal(stand.elevenlabsConversationId, null, "der übergebene Stand des Aufrufers wird nicht verändert");
});
