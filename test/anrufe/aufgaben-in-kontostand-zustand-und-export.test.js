import assert from "node:assert/strict";
import { test } from "node:test";

import { makeReadRoutes, STATE_CALLS } from "../../src/anrufe/routen/api-read.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitAbfrage } from "../gemeinsam/abfragen-zaehlen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { startRouterApp } from "../operator-route-app.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const HTTP_OK = 200;
const SUB = "sub-aufgaben";
const KUNDE = `t_${SUB}`;
const FREMDER = "t_fremd";
const GEHEIMNIS = "aufgaben-web-secret-0123456789";
const ZEIT = "2026-01-02T00:00:00.000Z";
const ANRUFE = STATE_CALLS + 1;
const AELTESTER = "anruf_1";
const VORLETZTER = `anruf_${ANRUFE - 1}`;
const NEUESTER = `anruf_${ANRUFE}`;

const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_' || $1, 'outbound', 'completed', '+4930555000201', '+4915112345678', 'Ziel', $3, 600, 'telnyx')`;
const AUFGABE_SQL = "INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)";
const MELDUNG_SQL = "INSERT INTO notification (id, tenant_id, title, body, call_id, at, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)";

const aufgabe = (id, callId, { type = "todo", done = false } = {}) => ({ id, callId, text: `Text von ${id}`, type, done, createdAt: ZEIT });
const meldung = (id, callId, reason = null) => ({ id, title: `Titel von ${id}`, body: "Inhalt", callId, reason, at: ZEIT });

const ALT = aufgabe("aufgabe_alt", AELTESTER);
const ERLEDIGT = aufgabe("aufgabe_erledigt", VORLETZTER, { done: true });
const OFFEN = aufgabe("aufgabe_offen", NEUESTER);
const TERMIN = aufgabe("aufgabe_termin", NEUESTER, { type: "appointment" });
const MELDUNG_ALT = meldung("meldung_alt", AELTESTER);
const MELDUNG_NEU = meldung("meldung_neu", NEUESTER, "mailbox");

const ALLE = {
  actionItems: [TERMIN, OFFEN, ERLEDIGT, ALT],
  notifications: [MELDUNG_NEU, MELDUNG_ALT],
  aufgabenJeAnruf: { [NEUESTER]: [OFFEN.id, TERMIN.id], [VORLETZTER]: [ERLEDIGT.id], [AELTESTER]: [ALT.id] },
};
const NUR_GELESENE_ANRUFE = {
  actionItems: [TERMIN, OFFEN, ERLEDIGT],
  notifications: [MELDUNG_NEU],
  aufgabenJeAnruf: { [NEUESTER]: [OFFEN.id, TERMIN.id], [VORLETZTER]: [ERLEDIGT.id] },
};

const ANSICHTEN = [
  { name: "Kontostand", pfad: "/api/self-service/state", anrufe: ANRUFE, erwartet: ALLE },
  { name: "Datenexport", pfad: "/api/tenant-data/export", anrufe: ANRUFE, erwartet: ALLE },
  { name: "Zustand für den Assistenten", pfad: "/api/state", anrufe: STATE_CALLS, erwartet: NUR_GELESENE_ANRUFE },
];

async function legeAufgabeAn(client, tenantId, { id, callId, text, type, done, createdAt }) {
  await client.query(AUFGABE_SQL, [id, tenantId, callId, text, type, done, createdAt]);
}

async function legeDatenAn(db) {
  await db.query("INSERT INTO tenant (id) VALUES ($1)", [FREMDER]);
  for (let nummer = 1; nummer <= ANRUFE; nummer += 1) await db.query(ANRUF_SQL, [`anruf_${nummer}`, KUNDE, ZEIT]);
  await db.query(ANRUF_SQL, ["anruf_fremd", FREMDER, ZEIT]);
  for (const eintrag of [ALT, ERLEDIGT, OFFEN, TERMIN]) await legeAufgabeAn(db, KUNDE, eintrag);
  await legeAufgabeAn(db, FREMDER, aufgabe("aufgabe_fremd", "anruf_fremd"));
  for (const [tenantId, { id, title, body, callId, at, reason }] of [
    [KUNDE, MELDUNG_ALT],
    [KUNDE, MELDUNG_NEU],
    [FREMDER, meldung("meldung_fremd", "anruf_fremd")],
  ]) {
    await db.query(MELDUNG_SQL, [id, tenantId, title, body, callId, at, reason]);
  }
}

async function starte(t, speicherLaeufer = (runner) => runner) {
  const { db, runner } = await makePgTestStore();
  const store = makePgStore(speicherLaeufer(runner));
  await store.init();
  const config = withConfigNamespaces({ paymentEnabled: true, minutenJeTarif: KONTINGENT_JE_TARIF });
  const konto = await starteSelfServiceApp({
    store,
    runner,
    secret: GEHEIMNIS,
    sub: SUB,
    tenantId: KUNDE,
    email: "aufgaben@kunde.invalid",
    aktiv: true,
    audit: () => {},
    config,
    billing: {},
    provision: async () => {},
  });
  t.after(konto.close);
  const lesen = await startRouterApp(
    makeReadRoutes({
      store,
      config,
      audit: () => {},
      tenant: { requestTenant: () => KUNDE, requireTenant: () => KUNDE, tenantOwnsCall: () => true },
    }),
  );
  t.after(lesen.close);
  await legeDatenAn(db);
  return async (pfad) => {
    const base = pfad.startsWith("/api/self-service/") ? konto.base : lesen.base;
    const antwort = await abrufMitFrist(`${base}${pfad}`, { headers: { cookie: konto.cookie } });
    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, text);
    return JSON.parse(text);
  };
}

for (const { name, pfad, anrufe, erwartet } of ANSICHTEN) {
  test(`${name}: Aufgaben und Meldungen des Kunden stehen vollständig und neueste zuerst in der Antwort`, async (t) => {
    const abrufen = await starte(t);
    const { calls, actionItems, notifications } = await abrufen(pfad);
    const mitAufgaben = calls.filter((anruf) => anruf.actionItemIds.length > 0);
    assert.equal(calls.length, anrufe);
    assert.deepEqual(
      { actionItems, notifications, aufgabenJeAnruf: Object.fromEntries(mitAufgaben.map((anruf) => [anruf.id, anruf.actionItemIds])) },
      erwartet,
    );
  });

  test(`${name}: Entsteht während des Abrufs eine Aufgabe, nennen Aufgabenliste und Anrufe trotzdem dieselben Aufgaben`, async (t) => {
    const neu = { an: false, anzahl: 0 };
    const abrufen = await starte(t, (runner) =>
      mitAbfrage(runner, async (client, sql, werte) => {
        const ergebnis = await client.query(sql, werte);
        if (neu.an && /\bFROM action_item\b/.test(sql)) {
          neu.anzahl += 1;
          await legeAufgabeAn(client, KUNDE, aufgabe(`aufgabe_waehrend_${neu.anzahl}`, NEUESTER));
        }
        return ergebnis;
      }),
    );
    neu.an = true;
    const { calls, actionItems } = await abrufen(pfad);
    assert.ok(neu.anzahl > 0, "Ausgangslage: während des Abrufs ist eine Aufgabe entstanden");
    assert.deepEqual(
      actionItems.map((eintrag) => eintrag.id).sort(),
      calls.flatMap((anruf) => anruf.actionItemIds).sort(),
      "die Aufgabenliste nennt andere Aufgaben als die Anrufe",
    );
  });
}
