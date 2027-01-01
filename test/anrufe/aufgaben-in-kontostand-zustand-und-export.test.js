import assert from "node:assert/strict";
import { test } from "node:test";

import { makeReadRoutes, STATE_CALLS } from "../../src/anrufe/routen/api-read.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitAbfrage } from "../gemeinsam/abfragen-zaehlen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { andereInstanzSchreibtZuerst } from "../gemeinsam/datenbank-stoerung.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { fuegeBestandszeileEin } from "../gemeinsam/testdatenbank-bestand.js";
import { startRouterApp } from "../operator-route-app.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";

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

async function starte(t, speicherLaeufer = (runner) => runner, saeen = legeDatenAn) {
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
  await saeen(db, store);
  return async (pfad) => {
    const base = pfad.startsWith("/api/self-service/") ? konto.base : lesen.base;
    const antwort = await abrufMitFrist(`${base}${pfad}`, { headers: { cookie: konto.cookie } });
    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, text);
    return JSON.parse(text);
  };
}

const OHNE_SUPERUSER_SQL = `CREATE ROLE aufgaben_leser NOSUPERUSER NOBYPASSRLS;
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO aufgaben_leser;
  GRANT hermes_system_leser TO aufgaben_leser WITH INHERIT FALSE;
  SET ROLE aufgaben_leser`;

const alsSuperuser = (db) => async (text) => {
  await db.query("RESET ROLE");
  try {
    return await db.query(text);
  } finally {
    await db.query("SET ROLE aufgaben_leser");
  }
};

async function aufgabeEntstehtBeimLesen(t, db) {
  await legeDatenAn(db);
  await db.exec(OHNE_SUPERUSER_SQL);
  return andereInstanzSchreibtZuerst(t, alsSuperuser(db), {
    tabelle: "action_item",
    wenn: `gelesen.id = '${OFFEN.id}'`,
    schreibt: `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at)
      VALUES ('aufgabe_waehrend', '${KUNDE}', '${NEUESTER}', 'Text', 'todo', false, '${ZEIT}')`,
  });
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
    let andere;
    const abrufen = await starte(t, undefined, async (db) => {
      andere = await aufgabeEntstehtBeimLesen(t, db);
    });
    const { calls, actionItems } = await abrufen(pfad);
    await andere.beheben();
    assert.ok(actionItems.some(({ id }) => id === OFFEN.id), "Ausgangslage: die Antwort enthält die schon vorhandene Aufgabe");
    assert.deepEqual(
      actionItems.map((eintrag) => eintrag.id).sort(),
      calls.flatMap((anruf) => anruf.actionItemIds).sort(),
      "die Aufgabenliste nennt andere Aufgaben als die Anrufe",
    );
  });
}

const AUSZUG = "/api/tenant-data/export";
const WIE_IM_EXPORT = { umfang: "Feld für Feld wie im Datenexport", zusatzGefuellt: {}, zusatzUnbekannt: {} };
const EXPORT_UND_MINUTEN = {
  umfang: "Feld für Feld wie im Datenexport und zusätzlich mit gesprochenen und verbrauchten Minuten",
  zusatzGefuellt: { talkedMinutes: 1, usedMinutes: 1 },
  zusatzUnbekannt: { talkedMinutes: 0, usedMinutes: 0 },
};
const LISTEN = [
  { name: "Kontostand", pfad: "/api/self-service/state", ...EXPORT_UND_MINUTEN },
  { name: "Zustand für den Assistenten", pfad: "/api/state", ...WIE_IM_EXPORT },
];
const einzelnAbgerufen = (abrufen, kennungen) => Promise.all(kennungen.map((id) => abrufen(`/api/calls/${id}`)));
const ANRUFANSICHTEN = [
  ...LISTEN.map(({ pfad, ...ansicht }) => ({ ...ansicht, liesAnrufe: async (abrufen) => (await abrufen(pfad)).calls })),
  { name: "Einzelner Anruf", ...WIE_IM_EXPORT, liesAnrufe: einzelnAbgerufen },
];
const VERLAUF_SQL = "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, $3, $4, $5)";

const LAUFEND = "anruf_laufend";
const BEENDET = "anruf_beendet";
const VERLAUF = [
  { role: "agent", text: "Zuerst die Begrüßung", at: ZEIT },
  { role: "caller", text: "Dann die Antwort", at: ZEIT },
  { role: "agent", text: "Am Ende der Abschied", at: ZEIT },
];

const jedesFeld = (id, status) => ({
  id,
  tenantId: KUNDE,
  streamToken: `strom_${id}`,
  twilioSid: `sid_${id}`,
  direction: "outbound",
  status,
  from: "+4930555000201",
  to: "+4915112345678",
  goal: "Termin vereinbaren",
  openingLine: "Es geht um einen Termin.",
  openingLineSha256: "pruefsumme",
  briefing: "Vormittags",
  constraints: "Nicht am Montag",
  context: { grund: "Kontrolle" },
  mandate: { darf: ["zusagen"] },
  callerName: "Jonas",
  language: "fr",
  languageExplicit: true,
  recipientName: "Praxis Meier",
  maxDurationS: 600,
  requestedBy: "assistent",
  provider: "telnyx",
  startedAt: "2026-01-02T00:00:01.000Z",
  answeredAt: "2026-01-02T00:00:02.000Z",
  answeredUnclearReason: "kein_signal",
  endedAt: "2026-01-02T00:00:03.000Z",
  appointmentDate: "2026-01-09",
  appointmentTime: "09:30",
  amount: "12.50",
  currency: "EUR",
  calleeConfirmedTimezone: "Europe/Berlin",
  calleeConfirmedTimezoneOrigin: "gespraech",
  calleeConfirmedTimezoneAt: "2026-01-02T00:00:04.000Z",
  menuOnly: true,
  auswertung: "fertig",
  summary: "Termin am 9. Januar.",
  failureReason: "aufgelegt",
  billedAt: "2026-01-02T00:00:05.000Z",
  callControlId: `steuerung_${id}`,
  assistantId: "assistent_1",
  calleeIsOwner: true,
  callerIsOwner: true,
  elevenlabsConversationId: `gespraech_${id}`,
  sipCallId: `sip_${id}`,
  result: { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Neun Uhr passt." }, nextSteps: "Karte mitbringen" },
  consults: [{ id: "frage_1", question: "Passt neun Uhr?" }],
  lookupLog: [{ frage: "Adresse", antwort: "Hauptstraße 1" }],
  noSpeechStreak: 2,
  consultPolledAtMs: 1767312000123,
  fromActualE164: "+4930555000202",
  fromSource: "nummer",
  elDetectorCounts: { stimmenAnzahl: 3 },
});

async function legeAnrufAn(db, werte, verlauf = []) {
  await fuegeBestandszeileEin(db, "calls", { werte, pfad: werte.id });
  for (const { role, text, at } of verlauf) await db.query(VERLAUF_SQL, [werte.id, werte.tenantId, role, text, at]);
}

async function legeVolleAnrufeAn(db) {
  for (const [id, status] of [
    [BEENDET, "completed"],
    [LAUFEND, "active"],
  ]) {
    await legeAnrufAn(db, jedesFeld(id, status), VERLAUF);
    await legeAufgabeAn(db, KUNDE, aufgabe(`aufgabe_${id}`, id));
  }
}

for (const { name, umfang, zusatzGefuellt, zusatzUnbekannt, liesAnrufe } of ANRUFANSICHTEN) {
  test(`${name}: Ein laufender und ein beendeter Anruf mit lauter gefüllten Feldern stehen ${umfang} da`, async (t) => {
    const abrufen = await starte(t, undefined, legeVolleAnrufeAn);
    const auszug = (await abrufen(AUSZUG)).calls;
    const leereFelder = auszug.flatMap((anruf) => Object.keys(anruf).filter((feld) => !anruf[feld]));
    assert.deepEqual(leereFelder, [], "Ausgangslage: jedes sichtbare Feld hat einen Wert, ein neues gehört in jedesFeld");

    const calls = await liesAnrufe(abrufen, [LAUFEND, BEENDET]);
    assert.deepEqual(calls, auszug.map((anruf) => ({ ...anruf, ...zusatzGefuellt })));
    assert.deepEqual(
      calls.map(({ id, transcript, stimmenAnzahl }) => ({ id, transcript, stimmenAnzahl })),
      [
        { id: LAUFEND, transcript: VERLAUF, stimmenAnzahl: 3 },
        { id: BEENDET, transcript: [], stimmenAnzahl: 3 },
      ],
    );
  });

  test(`${name}: Ein Anruf, zu dem noch nichts bekannt ist, steht ${umfang} da`, async (t) => {
    const abrufen = await starte(t, undefined, (db) =>
      legeAnrufAn(db, { id: "anruf_leer", tenantId: KUNDE, streamToken: "strom_leer", direction: "inbound", status: "active", startedAt: ZEIT }),
    );
    const calls = await liesAnrufe(abrufen, ["anruf_leer"]);
    const auszug = (await abrufen(AUSZUG)).calls;
    assert.deepEqual(calls, auszug.map((anruf) => ({ ...anruf, ...zusatzUnbekannt })));
    assert.deepEqual(
      calls.map(({ id, transcript, actionItemIds, result }) => ({ id, transcript, actionItemIds, result })),
      [{ id: "anruf_leer", transcript: [], actionItemIds: [], result: null }],
    );
  });

  for (const { fall, felder, erwartet } of [
    {
      fall: "nur mit Zielbewertung",
      felder: { objectiveAchieved: "true" },
      erwartet: { reached: null, counterpartyAnswer: null, nextSteps: null },
    },
    {
      fall: "im alten Format",
      felder: { result: { counterparty: { confirmed: true } }, menuOnly: false, summary: "Der Termin steht." },
      erwartet: { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Der Termin steht." }, nextSteps: null },
    },
  ]) {
    test(`${name}: Ein älterer Anruf ${fall} zeigt sein Ergebnis`, async (t) => {
      const abrufen = await starte(t, undefined, (db) =>
        legeAnrufAn(db, { id: "anruf_aelter", tenantId: KUNDE, streamToken: "strom_aelter", direction: "outbound", status: "completed", startedAt: ZEIT, endedAt: ZEIT, ...felder }),
      );
      const calls = await liesAnrufe(abrufen, ["anruf_aelter"]);
      assert.deepEqual(calls.map((anruf) => anruf.result), [erwartet]);
    });
  }

  test(`${name}: Der Verlauf beendeter Anrufe und das Zugangszeichen des Tonstroms verlassen die Datenbank nicht`, async (t) => {
    const geliefert = [];
    const abrufen = await starte(
      t,
      (runner) =>
        mitAbfrage(runner, async (client, sql, werte) => {
          const ergebnis = await client.query(sql, werte);
          geliefert.push(...(ergebnis.rows ?? []));
          return ergebnis;
        }),
      (db) => legeAnrufAn(db, jedesFeld(BEENDET, "completed"), VERLAUF),
    );
    geliefert.length = 0;
    const calls = await liesAnrufe(abrufen, [BEENDET]);
    assert.deepEqual(calls.map((anruf) => anruf.id), [BEENDET]);
    const daten = JSON.stringify(geliefert);
    assert.ok(daten.includes(BEENDET), "Ausgangslage: die Datenbank hat den Anruf geliefert");
    const unnoetig = [...VERLAUF.map(({ text }) => text), `strom_${BEENDET}`].filter((wert) => daten.includes(wert));
    assert.deepEqual(unnoetig, [], "gelesen, obwohl die Ansicht es nicht zeigt");
  });
}

const EIGENE_AUFGABE = aufgabe("aufgabe_eigen", LAUFEND);
const EIGENE_MELDUNG = meldung("meldung_eigen", LAUFEND);

async function legeFremdesAmEigenenAnrufAn(db) {
  await db.query("INSERT INTO tenant (id) VALUES ($1)", [FREMDER]);
  await legeAnrufAn(db, jedesFeld(LAUFEND, "active"), VERLAUF);
  for (const [tenantId, eintrag] of [[KUNDE, EIGENE_AUFGABE], [FREMDER, aufgabe("aufgabe_fremd", LAUFEND)]]) await legeAufgabeAn(db, tenantId, eintrag);
  for (const [tenantId, { id, title, body, callId, at, reason }] of [[KUNDE, EIGENE_MELDUNG], [FREMDER, meldung("meldung_fremd", LAUFEND)]])
    await db.query(MELDUNG_SQL, [id, tenantId, title, body, callId, at, reason]);
  await db.query(VERLAUF_SQL, [LAUFEND, FREMDER, "caller", "Fremder Satz", ZEIT]);
}

for (const { name, pfad } of LISTEN) {
  test(`${name}: Zeigen Aufgabe, Meldung und Verlauf eines anderen Kunden auf den eigenen Anruf, erscheinen sie nicht`, async (t) => {
    const abrufen = await starte(t, undefined, legeFremdesAmEigenenAnrufAn);
    const { calls, actionItems, notifications } = await abrufen(pfad);
    assert.deepEqual(
      { actionItems, notifications, anrufe: calls.map(({ id, actionItemIds, transcript }) => ({ id, actionItemIds, transcript })) },
      { actionItems: [EIGENE_AUFGABE], notifications: [EIGENE_MELDUNG], anrufe: [{ id: LAUFEND, actionItemIds: [EIGENE_AUFGABE.id], transcript: VERLAUF }] },
    );
  });
}

test("Einzelner Anruf: Zeigen Aufgabe und Verlauf eines anderen Kunden auf den eigenen Anruf, erscheinen sie nicht", async (t) => {
  const abrufen = await starte(t, undefined, legeFremdesAmEigenenAnrufAn);
  const { id, actionItemIds, transcript } = await abrufen(`/api/calls/${LAUFEND}`);
  assert.deepEqual({ id, actionItemIds, transcript }, { id: LAUFEND, actionItemIds: [EIGENE_AUFGABE.id], transcript: VERLAUF });
});

test("Datenexport: Ist ein Anruf nach 30 Tagen gelöscht, stehen seine wenige Minuten jüngere Aufgabe und Meldung weiter im Auszug", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const dreissigTage = 30 * 24 * 60 * 60_000;
  const fuenfMinuten = 5 * 60_000;
  const anrufende = new Date(jetztMs() - dreissigTage - fuenfMinuten).toISOString();
  const kurzDanach = new Date(jetztMs() - dreissigTage + fuenfMinuten).toISOString();
  const abrufen = await starte(t, undefined, async (db, store) => {
    await legeAnrufAn(db, { id: "anruf_geloescht", tenantId: KUNDE, direction: "outbound", status: "completed", startedAt: anrufende, endedAt: anrufende, streamToken: "strom_geloescht" });
    await db.query(AUFGABE_SQL, ["aufgabe_bleibt", KUNDE, "anruf_geloescht", "Unterlagen senden", "todo", false, kurzDanach]);
    await db.query(MELDUNG_SQL, ["meldung_bleibt", KUNDE, "Anruf beendet", "Bitte ansehen", "anruf_geloescht", kurzDanach, null]);
    await store.pruneOldData(30, 30);
  });

  const { calls, actionItems, notifications } = await abrufen(AUSZUG);

  assert.deepEqual(
    { calls, actionItems, notifications },
    {
      calls: [],
      actionItems: [{ id: "aufgabe_bleibt", callId: "anruf_geloescht", text: "Unterlagen senden", type: "todo", done: false, createdAt: kurzDanach }],
      notifications: [{ id: "meldung_bleibt", title: "Anruf beendet", body: "Bitte ansehen", callId: "anruf_geloescht", reason: null, at: kurzDanach }],
    },
  );
});
