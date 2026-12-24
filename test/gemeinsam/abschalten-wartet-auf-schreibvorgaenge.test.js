import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import pg from "pg";

import { makeGracefulShutdown } from "../../src/abschalten.js";
import { REIFE, USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART, KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { echteDatenbank } from "./echtes-postgres.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "./erfundene-geheimnisse.js";
import { pgSpeicherKonfiguration } from "./pg-start-umgebung.js";
import { importNachKonfiguration } from "./umgebung-import.js";

const ZEITGRENZE_MS = 240_000;
const FALL_GRENZE = { timeout: 30_000 };
const GESAMTFRIST_MS = 60_000;
const LESEFRIST_MS = 20_000;
const RUNDEN_DER_DATENBANK = 40;
const ALLES_GESCHRIEBEN = "[shutdown] Alle Schreibvorgänge abgeschlossen";
const DATENBANKFEHLER = "Platte voll (Test)";
const ZEITPUNKT = "2026-11-17T10:00:00.000Z";
const FRIST_FAELLIG = "2099-01-01T00:00:00.000Z";
const MODELL = "test-modell-ein-dollar";
const KI_PREISE = Object.freeze({
  modelPricesUsd: { [MODELL]: { inPerMTok: 1, cacheWritePerMTok: 1, cacheReadPerMTok: 1, outPerMTok: 1 } },
  usdToEur: 1,
});
const TOKENS = Object.freeze({ inputUncachedTokens: 1_000, inputCacheWriteTokens: 0, inputCacheReadTokens: 0, outputTokens: 0, model: MODELL });

const ANRUF_LESEN = /FROM anruf_schluessel/;
const VERBRAUCH_BUCHEN = /^\s*INSERT INTO usage\b/;
const TRANSKRIPT_ANHAENGEN = /INSERT INTO transcript_segment/;
const ANRUF_ANLEGEN = /^\s*INSERT INTO call\b/;

const haltestellen = [];

function halteAn(muster) {
  const angekommen = Promise.withResolvers();
  const entscheidung = Promise.withResolvers();
  haltestellen.push({ muster, angekommen: angekommen.resolve, entschieden: entscheidung.promise });
  return {
    angekommen: angekommen.promise,
    weiter: () => entscheidung.resolve(null),
    scheitern: () => entscheidung.resolve(new Error(DATENBANKFEHLER)),
  };
}

async function anHaltestelle(text) {
  const stelle = haltestellen.findIndex(({ muster }) => muster.test(text));
  if (stelle < 0) return;
  const [halt] = haltestellen.splice(stelle, 1);
  halt.angekommen();
  const fehler = await halt.entschieden;
  if (fehler) throw fehler;
}

function poolMitHaltestellen(t) {
  const Unveraendert = pg.Pool;
  t.after(() => {
    pg.Pool = Unveraendert;
  });
  pg.Pool = class PoolMitHaltestellen extends Unveraendert {
    async connect() {
      const verbindung = await super.connect();
      return {
        query: async (text, werte) => {
          await anHaltestelle(text);
          return verbindung.query(text, werte);
        },
        release: (fehler) => verbindung.release(fehler),
      };
    }
  };
}

async function oeffneFassade(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  poolMitHaltestellen(t);
  const [store, { bookTokenUsage }] = await importNachKonfiguration(
    {},
    {
      store: { ...pgSpeicherKonfiguration(db.adresse), webhookZustellungZugriffFristMs: LESEFRIST_MS },
      billing: { ttsQuotaCycleAnchorDay: 1 },
      llm: KI_PREISE,
      auth: { webhookZustellungSecret: WEB_SITZUNGS_GEHEIMNIS },
    },
    () => import("../../src/store.js"),
    () => import("../../src/billing/eingang.ts"),
  );
  await store.oeffneSpeicher();
  const verwaltung = await db.verbinden();
  verwaltung.on("error", () => {});
  return { store, bookTokenUsage, sql: (text, werte) => verwaltung.query(text, werte) };
}

let kundenZaehler = 0;

async function neuerKunde({ sql }) {
  kundenZaehler += 1;
  const tenantId = `t_abschalten_${kundenZaehler}`;
  await sql("INSERT INTO tenant (id, status, private_number) VALUES ($1, 'active', '+4915112340099')", [tenantId]);
  return tenantId;
}

const anrufFelder = (tenantId) => ({ direction: "outbound", from: "+4930555000402", to: "+4915112340012", goal: "Termin", tenantId, provider: "telnyx" });

async function kundeMitAnruf(lage) {
  const tenantId = await neuerKunde(lage);
  const anruf = lage.store.createCall(anrufFelder(tenantId));
  anruf.costProfile = KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI;
  const { id: callId } = anruf;
  await lage.store.persistCall(callId);
  return { tenantId, callId, stand: await lage.store.leseCall(callId) };
}

function offeneAnfrage() {
  const httpServer = Object.assign(new EventEmitter(), { close() {}, closeIdleConnections() {}, closeAllConnections() {} });
  const antwort = Object.assign(new EventEmitter(), { writableEnded: false });
  return { httpServer, eintreffen: () => httpServer.emit("request", {}, antwort), beenden: () => antwort.emit("close") };
}

function abschalten({ store }, { beweis = async () => null, httpServer = offeneAnfrage().httpServer, vorSignal = () => {}, stopQueue } = {}) {
  const protokoll = [];
  const wartetAufSchreiben = Promise.withResolvers();
  const lauf = { exit: null, protokoll, wartetAufSchreiben: wartetAufSchreiben.promise };
  const stoppen = makeGracefulShutdown({
    httpServer,
    store,
    config: { server: { shutdownDrainTimeoutMs: GESAMTFRIST_MS } },
    ...(stopQueue ? { stopQueue } : {}),
    instanzTakt: { stoppen: async () => wartetAufSchreiben.resolve(), abmelden: async () => {} },
    exit: (code) => {
      lauf.exit ??= { code, stand: beweis() };
    },
    log: (zeile) => protokoll.push(zeile),
    logError: (zeile) => protokoll.push(zeile),
  });
  vorSignal();
  lauf.beendet = stoppen("SIGTERM");
  return lauf;
}

async function datenbankAntwortetWeiter({ sql }) {
  for (let runde = 0; runde < RUNDEN_DER_DATENBANK; runde += 1) await sql("SELECT 1");
}

async function bisAngehalten(halt, vorgang) {
  const vorzeitig = vorgang.then(
    () => "fertig",
    (fehler) => fehler.message,
  );
  const zuerst = await Promise.race([halt.angekommen.then(() => null), vorzeitig]);
  assert.equal(zuerst, null, `Testaufbau: der Schreibvorgang endete vor der Haltestelle: ${zuerst}`);
}

function pruefeExit0({ exit, protokoll }) {
  assert.equal(exit?.code, 0, protokoll.join("\n"));
  assert.ok(protokoll.includes(ALLES_GESCHRIEBEN), `"${ALLES_GESCHRIEBEN}" fehlt:\n${protokoll.join("\n")}`);
}

function pruefeExit1({ exit, protokoll }) {
  assert.equal(exit?.code, 1, `ein verlorener Schreibvorgang endet mit Exit 1:\n${protokoll.join("\n")}`);
  assert.ok(
    protokoll.some((zeile) => zeile.startsWith("[shutdown]") && zeile.includes("FEHLGESCHLAGEN") && zeile.includes(DATENBANKFEHLER)),
    `das Abschalten nennt den Datenbankfehler:\n${protokoll.join("\n")}`,
  );
  assert.ok(!protokoll.includes(ALLES_GESCHRIEBEN), "bei einem Fehler meldet Hermes nicht, alles sei geschrieben");
}

const zeileDa = (sql, text, werte) => sql(text, werte).then(({ rowCount }) => rowCount > 0);

const SCHREIBER = [
  {
    name: "eine Verbrauchsbuchung,",
    schreibt: VERBRAUCH_BUCHEN,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.trackUsage(tenantId, TOKENS, KI_PREISE),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM usage WHERE tenant_id = $1 AND input_tokens = 1000", [tenantId]),
  },
  {
    name: "eine Transkriptzeile,",
    haeltBei: ANRUF_LESEN,
    schreibt: TRANSKRIPT_ANHAENGEN,
    starte: ({ store, callId }) => store.addTranscript(callId, "caller", "Donnerstag um zehn"),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM transcript_segment WHERE call_id = $1 AND text = 'Donnerstag um zehn'", [callId]),
  },
  {
    name: "das Anlegen eines Anrufs,",
    schreibt: ANRUF_ANLEGEN,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.persistCall(store.createCall(anrufFelder(tenantId)).id),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM call WHERE tenant_id = $1", [tenantId]),
  },
  {
    name: "der Anspruch auf einen ausgehenden Anruf,",
    schreibt: ANRUF_ANLEGEN,
    ohneAnruf: true,
    starte: ({ store, tenantId }) =>
      store.beanspruecheAnruf({
        felder: anrufFelder(tenantId),
        tenantId,
        platz: { tenantId, weg: "telnyx", hoechstzahlKunde: 5, maxDauerS: 600 },
        wartet: false,
        pruefe: async () => null,
        messung: { stoppeSperre: () => {}, teil: (_name, lauf) => lauf() },
      }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM call WHERE tenant_id = $1", [tenantId]),
  },
  {
    name: "das Ende eines Anrufs,",
    haeltBei: ANRUF_LESEN,
    schreibt: /UPDATE call SET status/,
    starte: ({ store, callId }) => store.endCallRecord(callId, "completed"),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND status = 'completed'", [callId]),
  },
  {
    name: "die Gesprächskennung eines Anrufs,",
    schreibt: /UPDATE call SET elevenlabs_conversation_id/,
    starte: ({ store, callId, stand }) => store.bindInboundElConversation(callId, { conversationId: `conv_${callId}`, nowIso: ZEITPUNKT, stand }).dauerhaft,
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND elevenlabs_conversation_id = 'conv_' || id", [callId]),
  },
  {
    name: "der Vermerk einer Rückfrage-Abfrage,",
    schreibt: /UPDATE call SET consult_polled_at_ms/,
    starte: ({ store, callId }) => store.noteConsultPoll(callId),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND consult_polled_at_ms > 0", [callId]),
  },
  {
    name: "die Höchstdauer eines Anrufs,",
    schreibt: /INSERT INTO anruf_frist/,
    starte: ({ store, callId, tenantId }) => store.setzeHoechstdauerFrist({ callId, tenantId, faelligAt: FRIST_FAELLIG, maxDurationS: 600 }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'hoechstdauer'", [callId]),
  },
  {
    name: "ein Kostenbeleg,",
    haeltBei: ANRUF_LESEN,
    schreibt: /INSERT INTO call_cost_evidence/,
    starte: ({ store, callId }) =>
      store.recordCallCostEvidence({ callId, traeger: KOSTENART.TELNYX_SIP, reife: REIFE.BELEGT, betragMikroCents: 1234, waehrung: "EUR", quelle: "test" }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call_cost_evidence WHERE call_id = $1", [callId]),
  },
  {
    name: "eine abgerechnete Sprachminute,",
    schreibt: /INSERT INTO usage_event/,
    starte: ({ store, callId, tenantId }) =>
      store.recordUsageEventBestaetigt({ id: `ue_voice_${callId}`, tenantId, callId, kind: USAGE_EVENT_KIND.VOICE_MINUTE, quantity: 1, costCents: 0, occurredAt: ZEITPUNKT }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM usage_event WHERE call_id = $1", [callId]),
  },
  {
    name: "der Zeichenzähler der Sprachausgabe,",
    schreibt: /UPDATE platform_tts_usage/,
    ohneAnruf: true,
    starte: ({ store }) => store.recordTtsCharacters(77, ZEITPUNKT),
    beweis: ({ sql }) => zeileDa(sql, "SELECT 1 FROM platform_tts_usage WHERE characters = 77", []),
  },
  {
    name: "ein Aktionspunkt,",
    schreibt: /INSERT INTO action_item/,
    starte: ({ store, callId }) => store.addActionItem(callId, "Zurückrufen"),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM action_item WHERE call_id = $1", [callId]),
  },
  {
    name: "eine Meldung im Posteingang,",
    schreibt: /INSERT INTO notification/,
    starte: ({ store, callId }) => store.addNotification("Anruf beendet", "Termin steht", callId),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM notification WHERE call_id = $1", [callId]),
  },
  {
    name: "das Löschen der Daten eines Kunden,",
    schreibt: /UPDATE tenant SET private_number = NULL/,
    starte: ({ store, tenantId }) => store.eraseTenantData(tenantId),
    beweis: async ({ sql, tenantId }) => !(await zeileDa(sql, "SELECT 1 FROM call WHERE tenant_id = $1", [tenantId])),
  },
];

async function kundeMitNummer({ sql, tenantId }, status) {
  const numberId = `num_${tenantId}`;
  const e164 = status === "active" ? `+4930555${String(kundenZaehler).padStart(6, "0")}` : null;
  await sql("INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ($1, $2, $3, 'telnyx', $4, 'DE')", [numberId, tenantId, e164, status]);
  return { numberId };
}

const NUMMER_IN_EINRICHTUNG = (umfeld) => kundeMitNummer(umfeld, "provisioning");
const NUMMER_AKTIV = (umfeld) => kundeMitNummer(umfeld, "active");
const gekaufteNummer = () => `+4989555${String(kundenZaehler).padStart(6, "0")}`;

const NUMMERNKAUF = {
  name: "das Aktivschalten einer gekauften Nummer,",
  schreibt: /UPDATE number SET status = 'active'/,
  ohneAnruf: true,
  vorher: NUMMER_IN_EINRICHTUNG,
  starte: ({ store, tenantId, numberId }) =>
    store.nummernkaufSql().nummerAktivieren({ tenantId, numberId, e164: gekaufteNummer(), providerNumberId: `anbieter_${numberId}` }),
  beweis: ({ sql, numberId }) => zeileDa(sql, "SELECT 1 FROM number WHERE id = $1 AND status = 'active' AND provider_number_id = 'anbieter_' || id", [numberId]),
};

const LEITUNGSPLATZ_FREIGEBEN = {
  name: "das Freigeben eines Leitungsplatzes,",
  schreibt: /^DELETE FROM leitungsplatz WHERE call_id = \$1$/,
  vorher: async ({ store, sql, callId, tenantId }) => {
    await store.leitungsplaetze.belegenEingehend({ callId, tenantId, weg: "telnyx", maxDauerS: 600 });
    assert.equal(await zeileDa(sql, "SELECT 1 FROM leitungsplatz WHERE call_id = $1", [callId]), true, "Testaufbau: der Platz ist belegt");
  },
  starte: ({ store, callId }) => store.leitungsplaetze.freigeben(callId),
  beweis: async ({ sql, callId }) => !(await zeileDa(sql, "SELECT 1 FROM leitungsplatz WHERE call_id = $1", [callId])),
};

const NUMMERN_SCHREIBER = [
  NUMMERNKAUF,
  {
    name: "der Anspruch auf einen Nummernkauf,",
    schreibt: /UPDATE number SET kauf_lauf = \$3/,
    ohneAnruf: true,
    vorher: NUMMER_IN_EINRICHTUNG,
    starte: ({ store, tenantId, numberId }) => store.nummernkaufSql().beanspruchen({ tenantId, numberId, lauf: "lauf_1" }),
    beweis: ({ sql, numberId }) => zeileDa(sql, "SELECT 1 FROM number WHERE id = $1 AND kauf_lauf = 'lauf_1'", [numberId]),
  },
  {
    name: "die Anforderung einer Ersatznummer,",
    schreibt: /INSERT INTO number \(/,
    ohneAnruf: true,
    vorher: NUMMER_AKTIV,
    starte: ({ store, tenantId, numberId }) => store.ersatzAnfordern({ tenantId, oldNumberId: numberId, maxNumbers: 1_000, lauf: "lauf_1" }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM number WHERE tenant_id = $1 AND status = 'provisioning'", [tenantId]),
  },
  {
    name: "der Auftrag zum Einrichten einer Nummer,",
    schreibt: /INSERT INTO provisioning_job/,
    ohneAnruf: true,
    vorher: NUMMER_IN_EINRICHTUNG,
    starte: ({ store, tenantId, numberId }) =>
      store.nummernSql().auftragAnlegen({ tenantId, numberId, idempotencyKey: `auftrag_${numberId}`, jetztIso: ZEITPUNKT }),
    beweis: ({ sql, numberId }) => zeileDa(sql, "SELECT 1 FROM provisioning_job WHERE number_id = $1", [numberId]),
  },
  {
    name: "der Stand eines Nummernauftrags,",
    schreibt: /UPDATE provisioning_job SET status/,
    ohneAnruf: true,
    vorher: async (umfeld) => {
      const { numberId } = await NUMMER_IN_EINRICHTUNG(umfeld);
      const { tenantId, store } = umfeld;
      const { id: jobId } = await store.nummernSql().auftragAnlegen({ tenantId, numberId, idempotencyKey: `auftrag_${numberId}`, jetztIso: ZEITPUNKT });
      return { jobId };
    },
    starte: ({ store, tenantId, jobId }) => store.nummernSql().auftragMarkieren({ tenantId, jobId, status: "done" }),
    beweis: ({ sql, jobId }) => zeileDa(sql, "SELECT 1 FROM provisioning_job WHERE id = $1 AND status = 'done'", [jobId]),
  },
  {
    name: "das Freigeben einer Nummer,",
    schreibt: /UPDATE number SET status = 'released'/,
    ohneAnruf: true,
    vorher: NUMMER_AKTIV,
    starte: ({ store, tenantId, numberId }) => store.nummernSql().nummerFreigeben({ tenantId, numberId }),
    beweis: ({ sql, numberId }) => zeileDa(sql, "SELECT 1 FROM number WHERE id = $1 AND status = 'released'", [numberId]),
  },
];

const KUNDEN_SCHREIBER = [
  {
    name: "der Abo-Stand eines Kunden,",
    schreibt: /UPDATE tenant SET stripe_subscription_id/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.setTenantSubscription(tenantId, { subscriptionId: `sub_${tenantId}`, cancelAtPeriodEnd: true }),
    beweis: ({ sql, tenantId }) =>
      zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND stripe_subscription_id = 'sub_' || id AND stripe_cancel_at_period_end", [tenantId]),
  },
  {
    name: "die Stripe-Kundennummer,",
    schreibt: /UPDATE tenant SET stripe_customer_id/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.stripeKundeSetzenFallsLeer(tenantId, `cus_${tenantId}`),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND stripe_customer_id = 'cus_' || id", [tenantId]),
  },
  {
    name: "die Sperre eines Kunden,",
    schreibt: /UPDATE tenant SET suspended_at/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.setSuspendedAtIfAbsent(tenantId),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND suspended_at IS NOT NULL", [tenantId]),
  },
  {
    name: "eine Einstellung,",
    schreibt: /INSERT INTO settings/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.updateSettings(tenantId, { agentName: "Frieda" }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM settings WHERE tenant_id = $1 AND agent_name = 'Frieda'", [tenantId]),
  },
  {
    name: "die private Nummer,",
    schreibt: /UPDATE tenant SET private_number = \$2/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.setPrivateNumber(tenantId, "+4915112340077"),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND private_number = '+4915112340077'", [tenantId]),
  },
  {
    name: "ein Kalendertermin,",
    schreibt: /INSERT INTO calendar_event/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.addCalendarEvent({ tenantId, title: "Zahnarzt", startIso: ZEITPUNKT, endIso: FRIST_FAELLIG }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM calendar_event WHERE tenant_id = $1", [tenantId]),
  },
];

const BETRIEBS_SCHREIBER = [
  {
    name: "die Anrufpause der Plattform,",
    schreibt: /INSERT INTO platform_anrufpause/,
    ohneAnruf: true,
    vorher: ({ sql }) => sql("DELETE FROM platform_anrufpause").then(() => ({})),
    starte: ({ store }) => store.setzeAnrufpause(true),
    beweis: ({ sql }) => zeileDa(sql, "SELECT 1 FROM platform_anrufpause WHERE an", []),
  },
  {
    name: "der Vermerk eines Ausfalls,",
    schreibt: /INSERT INTO outage_alert/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.ausfallSql().notizClaimen({ code: `ausfall:${tenantId}`, nowMs: Date.parse(ZEITPUNKT) }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM outage_alert WHERE code = 'ausfall:' || $1", [tenantId]),
  },
  {
    name: "die Bindung einer Plattformnummer,",
    schreibt: /INSERT INTO platform_number_use/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.plattformBindungenAbgleichen([{ purpose: `zweck_${tenantId}`, e164: gekaufteNummer(), provider: "telnyx" }]),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM platform_number_use WHERE purpose = 'zweck_' || $1", [tenantId]),
  },
  {
    name: "das Ende der Sperre auf ein Stripe-Ereignis,",
    schreibt: /UPDATE stripe_ereignis_register SET sperre_inhaber = NULL/,
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.stripeEreignisRegister.mitSchluessel(`evt_${tenantId}`, async () => null),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM stripe_ereignis_register WHERE schluessel = 'evt_' || $1 AND sperre_inhaber IS NULL", [tenantId]),
  },
  {
    name: "die Annahme eines Webhooks,",
    schreibt: /INSERT INTO webhook_zustellung/,
    ohneAnruf: true,
    vorher: ({ sql }) => sql("DELETE FROM webhook_zustellung").then(() => ({})),
    starte: ({ store, tenantId }) => store.webhookZustellung.annehmen({ anker: [`anker_${tenantId}`], callSid: tenantId }),
    beweis: ({ sql }) => zeileDa(sql, "SELECT 1 FROM webhook_zustellung", []),
  },
];

const ANRUF_SCHREIBER = [
  LEITUNGSPLATZ_FREIGEBEN,
  {
    name: "das Freigeben eines Rückfrageplatzes,",
    schreibt: /DELETE FROM konsult_platz WHERE platz_id/,
    vorher: async ({ store, callId, tenantId }) => ({
      platzId: await store.konsultPlaetze.belegen({ callId, tenantId, jeAnruf: 5, jeMandant: 5, haltefristMs: 600_000 }),
    }),
    starte: ({ store, platzId }) => store.konsultPlaetze.freigeben(platzId),
    beweis: async ({ sql, platzId }) => !(await zeileDa(sql, "SELECT 1 FROM konsult_platz WHERE platz_id = $1", [platzId])),
  },
  {
    name: "der Vermerk eines Wählversuchs,",
    schreibt: /INSERT INTO anrufstart_marker/,
    starte: ({ store, callId, tenantId }) => store.anrufstartMarker.setze({ callId, tenantId, jetztIso: ZEITPUNKT }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anrufstart_marker WHERE call_id = $1", [callId]),
  },
  {
    name: "der Stand des Vorspanns,",
    schreibt: /INSERT INTO vorspann_zustand/,
    starte: ({ store, callId, tenantId }) => store.vorspannZustand.anlegen({ tenantId, callId, token: "marke", text: "Guten Tag", ttlMs: 600_000 }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM vorspann_zustand WHERE call_id = $1", [callId]),
  },
  {
    name: "eine Frist des Vorspanns,",
    schreibt: /INSERT INTO anruf_frist/,
    vorher: ({ store, callId, tenantId }) => store.vorspannZustand.anlegen({ tenantId, callId, token: "marke", text: "Guten Tag", ttlMs: 600_000 }),
    starte: ({ store, callId, tenantId }) => store.setzeVorspannFrist({ tenantId, callId, frist: "klingel", faelligAt: FRIST_FAELLIG }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'klingel'", [callId]),
  },
  {
    name: "der Einkaufspreis eines Anrufs,",
    schreibt: /INSERT INTO anruf_kosten/,
    starte: ({ store, callId, tenantId }) =>
      store.anrufkosten.ablegen({ callId, tenantId, elevenlabsMikroUsd: 1, telnyxMinuten: 1, telnyxMikroUsd: 1, elevenlabsLoeschenOffen: false }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_kosten WHERE call_id = $1", [callId]),
  },
  {
    name: "der Vermerk, dass das Gespräch bei ElevenLabs gelöscht ist,",
    schreibt: /UPDATE anruf_kosten SET/,
    vorher: ({ store, callId, tenantId }) =>
      store.anrufkosten.ablegen({ callId, tenantId, elevenlabsMikroUsd: 1, telnyxMinuten: 1, telnyxMikroUsd: 1, elevenlabsLoeschenOffen: true }).then(() => ({})),
    starte: ({ store, callId, tenantId }) => store.anrufkosten.gespraechGeloescht({ callId, tenantId }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_kosten WHERE call_id = $1 AND NOT elevenlabs_loeschen_offen", [callId]),
  },
  {
    name: "der Anspruch auf den Nachlauf eines Anrufs,",
    schreibt: /UPDATE call SET el_nachlauf_started_at/,
    starte: ({ store, callId }) => store.beanspruecheInboundElNachlauf(callId, ZEITPUNKT),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND el_nachlauf_started_at IS NOT NULL", [callId]),
  },
  {
    name: "die Übernahme eines Anrufs von einer anderen Instanz,",
    schreibt: /UPDATE call SET instanz/,
    vorher: ({ sql, callId }) => sql("UPDATE call SET instanz = 'andere' WHERE id = $1", [callId]).then(() => ({})),
    starte: ({ store, callId, tenantId }) => store.uebernimmAnruf({ callId, tenantId, alt: "andere" }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND instanz <> 'andere'", [callId]),
  },
  {
    name: "der Vermerk, dass eine Rückfrage zugestellt ist,",
    schreibt: /UPDATE call SET consults = \(/,
    vorher: ({ sql, callId }) => sql(`UPDATE call SET consults = '[{"id":"frage_1","status":"open"}]' WHERE id = $1`, [callId]).then(() => ({})),
    starte: ({ store, callId, tenantId }) => store.zustellungSchreiben(callId, tenantId, "frage_1"),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND consults->0->>'askDeliveredAt' <> ''", [callId]),
  },
];

async function starteSchreiber(lage, fall, muster) {
  const kunde = fall.ohneAnruf ? { tenantId: await neuerKunde(lage) } : await kundeMitAnruf(lage);
  const umfeld = { ...lage, ...kunde };
  Object.assign(umfeld, await fall.vorher?.(umfeld));
  const halt = halteAn(muster);
  const vorgang = fall.starte(umfeld);
  const ende = Promise.allSettled([vorgang]);
  await bisAngehalten(halt, vorgang);
  return { halt, ende, beweis: () => fall.beweis(umfeld) };
}

const [VERBRAUCH, TRANSKRIPT] = SCHREIBER;

async function beimSignalLaufende(t, lage, schreiber) {
  for (const fall of schreiber) {
    await t.test(`läuft beim SIGTERM noch ${fall.name}${fall.haeltBei ? " und zwar beim Lesen des Anrufs davor," : ""} dann endet Hermes erst danach mit Exit 0, und es steht in der Datenbank`, FALL_GRENZE, async () => {
      const { halt, ende, beweis } = await starteSchreiber(lage, fall, fall.haeltBei ?? fall.schreibt);
      const lauf = abschalten(lage, { beweis });
      await lauf.wartetAufSchreiben;
      await datenbankAntwortetWeiter(lage);
      const zuFrueh = lauf.exit?.code;
      halt.weiter();
      await ende;
      await lauf.beendet;

      assert.equal(zuFrueh, undefined, `Hermes endete mit Exit ${zuFrueh}, bevor ${fall.name} zu Ende war`);
      pruefeExit0(lauf);
      assert.equal(await lauf.exit.stand, true, "beim Exit steht das Ergebnis in der Datenbank");
    });

    await t.test(`scheitert nach dem SIGTERM ${fall.name} dann endet Hermes mit Exit 1 und nennt den Fehler`, FALL_GRENZE, async () => {
      const { halt, ende } = await starteSchreiber(lage, fall, fall.schreibt);
      const lauf = abschalten(lage);
      await lauf.wartetAufSchreiben;
      halt.scheitern();
      await ende;
      await lauf.beendet;

      pruefeExit1(lauf);
    });
  }
}

async function vorOderWaehrendDesStoppens(t, lage) {
  for (const fall of [VERBRAUCH, TRANSKRIPT]) {
    await t.test(`scheitert ${fall.name} während noch eine Anfrage offen ist, dann Exit 1`, FALL_GRENZE, async () => {
      const { halt, ende } = await starteSchreiber(lage, fall, fall.schreibt);
      const anfrage = offeneAnfrage();
      const lauf = abschalten(lage, { httpServer: anfrage.httpServer, vorSignal: anfrage.eintreffen });
      halt.scheitern();
      await ende;
      await datenbankAntwortetWeiter(lage);
      assert.equal(lauf.exit, null, "Testaufbau: die offene Anfrage hält das Abschalten noch auf");
      anfrage.beenden();
      await lauf.beendet;

      pruefeExit1(lauf);
    });

    await t.test(`scheitert ${fall.name} während die Warteschlange noch stoppt, dann Exit 1`, FALL_GRENZE, async () => {
      const { halt, ende } = await starteSchreiber(lage, fall, fall.schreibt);
      const gestoppt = Promise.withResolvers();
      const lauf = abschalten(lage, { stopQueue: () => gestoppt.promise });
      halt.scheitern();
      await ende;
      await datenbankAntwortetWeiter(lage);
      assert.equal(lauf.exit, null, "Testaufbau: die Warteschlange hält das Abschalten noch auf");
      gestoppt.resolve(true);
      await lauf.beendet;

      pruefeExit1(lauf);
    });

    await t.test(`scheiterte schon vor dem SIGTERM ${fall.name} danach aber nichts mehr, dann Exit 0`, FALL_GRENZE, async () => {
      const { halt, ende } = await starteSchreiber(lage, fall, fall.schreibt);
      halt.scheitern();
      await ende;
      const lauf = abschalten(lage);
      await lauf.beendet;

      pruefeExit0(lauf);
    });
  }
}

async function sonderfaelle(t, lage) {
  await t.test("beginnt während des Wartens ein weiterer Schreibvorgang, wartet Hermes auch auf ihn", FALL_GRENZE, async () => {
    const erster = await starteSchreiber(lage, VERBRAUCH, VERBRAUCH.schreibt);
    const { tenantId, callId } = await kundeMitAnruf(lage);
    const lauf = abschalten(lage, { beweis: () => TRANSKRIPT.beweis({ ...lage, callId }) });
    await lauf.wartetAufSchreiben;
    await datenbankAntwortetWeiter(lage);
    const halt = halteAn(ANRUF_LESEN);
    const zweiter = TRANSKRIPT.starte({ ...lage, tenantId, callId });
    await bisAngehalten(halt, zweiter);
    erster.halt.weiter();
    await erster.ende;
    await datenbankAntwortetWeiter(lage);
    const zuFrueh = lauf.exit?.code;
    halt.weiter();
    await zweiter;
    await lauf.beendet;

    assert.equal(zuFrueh, undefined, "Hermes endete, bevor die später begonnene Transkriptzeile geschrieben war");
    pruefeExit0(lauf);
    assert.equal(await lauf.exit.stand, true, "die später begonnene Transkriptzeile steht beim Exit in der Datenbank");
  });

  await t.test("scheitert nach dem SIGTERM nur ein Lesen, dann ging nichts verloren, und Hermes endet mit Exit 0", FALL_GRENZE, async () => {
    const tenantId = await neuerKunde(lage);
    const halt = halteAn(/^\s*SELECT \* FROM usage\b/);
    const gelesen = lage.store.usageOf(tenantId);
    await bisAngehalten(halt, gelesen);
    const lauf = abschalten(lage);
    halt.scheitern();
    await assert.rejects(gelesen, { message: DATENBANKFEHLER });
    await lauf.beendet;

    pruefeExit0(lauf);
  });

  await t.test("scheitert beim Anlegen nach dem SIGTERM nur der Anrufzähler, dann steht der Anruf in der Datenbank, und Hermes endet mit Exit 1", FALL_GRENZE, async () => {
    const tenantId = await neuerKunde(lage);
    const halt = halteAn(VERBRAUCH_BUCHEN);
    const { id: callId } = lage.store.createCall(anrufFelder(tenantId));
    const angelegt = lage.store.persistCall(callId);
    await bisAngehalten(halt, angelegt);
    const lauf = abschalten(lage);
    await lauf.wartetAufSchreiben;
    halt.scheitern();
    await assert.doesNotReject(angelegt, "der Anruf gilt trotz des verlorenen Zählers als angelegt");
    await lauf.beendet;

    pruefeExit1(lauf);
    assert.equal(await zeileDa(lage.sql, "SELECT 1 FROM call WHERE id = $1", [callId]), true, "der Anruf selbst ist angelegt");
  });
}

async function gleichzeitigesLoeschen(t, lage) {
  await t.test("werden zwei Kunden gleichzeitig gelöscht, während ein fremder Schreibvorgang scheitert, dann sind beide danach gelöscht", FALL_GRENZE, async () => {
    const kunden = [await kundeMitAnruf(lage), await kundeMitAnruf(lage)];
    const fremder = await starteSchreiber(lage, TRANSKRIPT, TRANSKRIPT.schreibt);
    const loeschungen = Promise.all(kunden.map(({ tenantId }) => lage.store.eraseTenantData(tenantId)));
    const ergebnis = Promise.allSettled([loeschungen]);
    await datenbankAntwortetWeiter(lage);
    fremder.halt.scheitern();
    await fremder.ende;
    const [{ status, value, reason }] = await ergebnis;

    assert.equal(status, "fulfilled", `der Fehler eines fremden Kunden bricht das Löschen nicht ab: ${reason?.message}`);
    assert.deepEqual(value.map(({ calls }) => calls), [1, 1]);
    const { rowCount } = await lage.sql("SELECT 1 FROM call WHERE tenant_id = ANY($1)", [kunden.map(({ tenantId }) => tenantId)]);
    assert.equal(rowCount, 0, "von beiden Kunden bleibt kein Anruf zurück");
  });
}

const LESER = [
  { name: "der Einstellungen eines Kunden", liest: /LEFT JOIN settings s/, starte: ({ store, tenantId }) => store.kunde(tenantId) },
  { name: "des Abo-Stands", liest: /^SELECT status, idp_subject.* FROM tenant WHERE id = \$1$/, starte: ({ store, tenantId }) => store.aboGelesen(tenantId) },
  { name: "der Nummern eines Kunden", liest: /FROM number WHERE tenant_id = \$1 ORDER BY/, starte: ({ store, tenantId }) => store.nummernbildVon(tenantId) },
  { name: "des Kalenders", liest: /FROM calendar_event/, starte: ({ store, tenantId }) => store.getCalendar(tenantId) },
];

async function ohneVerlorenesSchreiben(t, lage) {
  for (const { name, liest, starte } of LESER) {
    await t.test(`scheitert nach dem SIGTERM nur das Lesen ${name}, dann ging nichts verloren, und Hermes endet mit Exit 0`, FALL_GRENZE, async () => {
      const tenantId = await neuerKunde(lage);
      const halt = halteAn(liest);
      const gelesen = starte({ ...lage, tenantId });
      await bisAngehalten(halt, gelesen);
      const lauf = abschalten(lage);
      halt.scheitern();
      await assert.rejects(gelesen, { message: DATENBANKFEHLER });
      await lauf.beendet;

      pruefeExit0(lauf);
    });
  }

  await t.test("speichert ein Kunde beim Abschalten eine ungültige private Nummer, bekommt er seine Fehlermeldung, und Hermes endet mit Exit 0", FALL_GRENZE, async () => {
    const tenantId = await neuerKunde(lage);
    const halt = halteAn(/^SELECT country FROM tenant/);
    const gespeichert = lage.store.setPrivateNumber(tenantId, "keine Nummer");
    await bisAngehalten(halt, gespeichert);
    const lauf = abschalten(lage);
    halt.weiter();
    await assert.rejects(gespeichert, { pruefung: true });
    await lauf.beendet;

    pruefeExit0(lauf);
    assert.equal(await zeileDa(lage.sql, "SELECT 1 FROM tenant WHERE id = $1 AND private_number = '+4915112340099'", [tenantId]), true, "die bisherige Nummer bleibt");
  });
}

async function aufeinanderfolgendeBuchungen(t, lage) {
  await t.test("läuft beim SIGTERM die erste von zwei aufeinanderfolgenden Buchungen eines KI-Verbrauchs, stehen beim Exit beide in der Datenbank", FALL_GRENZE, async () => {
    const { tenantId, callId } = await kundeMitAnruf(lage);
    const halt = halteAn(VERBRAUCH_BUCHEN);
    const { model, ...tokens } = TOKENS;
    const gebucht = lage.bookTokenUsage({ tenantId, callId, usage: { ...tokens, billingModelId: model } });
    await bisAngehalten(halt, gebucht);
    const beweis = () => zeileDa(lage.sql, "SELECT 1 FROM usage_event WHERE call_id = $1 AND kind = 'ai_token'", [callId]);
    const lauf = abschalten(lage, { beweis });
    await lauf.wartetAufSchreiben;
    halt.weiter();
    await lauf.beendet;
    await gebucht;

    pruefeExit0(lauf);
    assert.equal(await lauf.exit.stand, true, "beim Exit steht auch die zweite Buchung, das Verbrauchsereignis, in der Datenbank");
  });
}

async function verschluckterFehler(t, lage) {
  await t.test("scheitert nach dem SIGTERM das Freigeben eines Leitungsplatzes, sieht der Aufrufer keinen Fehler, Hermes endet aber mit Exit 1", FALL_GRENZE, async () => {
    const { halt, ende } = await starteSchreiber(lage, LEITUNGSPLATZ_FREIGEBEN, LEITUNGSPLATZ_FREIGEBEN.schreibt);
    const lauf = abschalten(lage);
    await lauf.wartetAufSchreiben;
    halt.scheitern();
    const [{ status }] = await ende;
    await lauf.beendet;

    assert.equal(status, "fulfilled", "das Auflegen bricht nicht am gescheiterten Freigeben ab");
    pruefeExit1(lauf);
  });
}

async function nummernkaufUeberDieTeilfrist(t, lage) {
  await t.test("überschreitet ein Nummernkauf die Teilfrist der Warteschlange, endet Hermes erst mit der aktiven Nummer in der Datenbank", FALL_GRENZE, async () => {
    const { halt, ende, beweis } = await starteSchreiber(lage, NUMMERNKAUF, NUMMERNKAUF.schreibt);
    steuereTestUhr({ art: "anhalten" });
    const lauf = abschalten(lage, { beweis, stopQueue: () => ende.then(() => true) });
    steuereTestUhr({ art: "vorstellen", ms: GESAMTFRIST_MS * 0.9 });
    await lauf.wartetAufSchreiben;
    assert.ok(lauf.protokoll.some((zeile) => zeile.includes("Warteschlange nicht rechtzeitig gestoppt")), "Testaufbau: die Teilfrist ist abgelaufen");
    await datenbankAntwortetWeiter(lage);
    const zuFrueh = lauf.exit?.code;
    halt.weiter();
    await ende;
    await lauf.beendet;

    assert.equal(zuFrueh, undefined, `Hermes endete mit Exit ${zuFrueh}, während die gekaufte Nummer noch aktiv geschaltet wurde`);
    pruefeExit0(lauf);
    assert.equal(await lauf.exit.stand, true, "beim Exit steht die gekaufte Nummer als aktiv in der Datenbank");
  });
}

test("Abschalten und laufende Schreibvorgänge", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lage = await oeffneFassade(t);
  if (!lage) return;
  t.beforeEach(() => haltestellen.splice(0));

  await beimSignalLaufende(t, lage, [...SCHREIBER, ...NUMMERN_SCHREIBER, ...KUNDEN_SCHREIBER, ...BETRIEBS_SCHREIBER, ...ANRUF_SCHREIBER]);
  await vorOderWaehrendDesStoppens(t, lage);
  await sonderfaelle(t, lage);
  await gleichzeitigesLoeschen(t, lage);
  await ohneVerlorenesSchreiben(t, lage);
  await aufeinanderfolgendeBuchungen(t, lage);
  await verschluckterFehler(t, lage);
  await nummernkaufUeberDieTeilfrist(t, lage);
});
