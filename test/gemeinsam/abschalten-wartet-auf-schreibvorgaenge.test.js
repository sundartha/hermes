import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { makeGracefulShutdown } from "../../src/abschalten.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { anruferImFenster } from "../helpers/eigene-nummer-verbinden.js";
import { stoereDatenbank } from "./datenbank-stoerung.js";
import { bisAngehalten, datenbankAntwortetWeiter, halteTabelleAn, oeffneSpeicherMitHaltestellen } from "./speicher-mit-haltestellen.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";

const ZEITGRENZE_MS = 240_000;
const FALL_GRENZE = { timeout: 30_000 };
const GESAMTFRIST_MS = 60_000;
const ALLES_GESCHRIEBEN = "[shutdown] Alle Schreibvorgänge abgeschlossen";
const ZEITPUNKT = "2026-11-17T10:00:00.000Z";
const FRIST_FAELLIG = "2099-01-01T00:00:00.000Z";
const MODELL = "test-modell-ein-dollar";
const KI_PREISE = Object.freeze({
  modelPricesUsd: { [MODELL]: { inPerMTok: 1, cacheWritePerMTok: 1, cacheReadPerMTok: 1, outPerMTok: 1 } },
  usdToEur: 1,
});
const TOKENS = Object.freeze({ inputUncachedTokens: 1_000, inputCacheWriteTokens: 0, inputCacheReadTokens: 0, outputTokens: 0, model: MODELL });

async function oeffneFassade(t) {
  const lage = await oeffneSpeicherMitHaltestellen(t, { llm: KI_PREISE });
  if (!lage) return null;
  const { bookTokenUsage } = await import("../../src/billing/eingang.ts");
  const { ladeSprachdienste } = await import("../../src/elevenlabs/registry.ts");
  const { zeichenzaehler } = await ladeSprachdienste();
  return { ...lage, bookTokenUsage, zeichenzaehler, sperren: await sperrAenderungen(t, lage.db.adresse) };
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

function pruefeExit0({ exit, protokoll }) {
  assert.equal(exit?.code, 0, protokoll.join("\n"));
  assert.ok(protokoll.includes(ALLES_GESCHRIEBEN), `"${ALLES_GESCHRIEBEN}" fehlt:\n${protokoll.join("\n")}`);
}

function pruefeExit1({ exit, protokoll }) {
  assert.equal(exit?.code, 1, `ein verlorener Schreibvorgang endet mit Exit 1:\n${protokoll.join("\n")}`);
}

const nimmEingehendAn = ({ store, tenantId }) =>
  store.beanspruecheEingehend({ felder: { ...anrufFelder(tenantId), direction: "inbound" }, tenantId, weg: "telnyx" });

const zeileDa = (sql, text, werte) => sql(text, werte).then(({ rowCount }) => rowCount > 0);

const SCHREIBER = [
  {
    name: "eine Verbrauchsbuchung,",
    schreibt: "usage",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.trackUsage(tenantId, TOKENS, KI_PREISE),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM usage WHERE tenant_id = $1 AND input_tokens = 1000", [tenantId]),
  },
  {
    name: "eine Transkriptzeile,",
    liestDavor: "call",
    schreibt: "transcript_segment",
    starte: ({ store, callId }) => store.addTranscript(callId, "caller", "Donnerstag um zehn"),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM transcript_segment WHERE call_id = $1 AND text = 'Donnerstag um zehn'", [callId]),
  },
  {
    name: "das Anlegen eines Anrufs,",
    schreibt: "call",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.persistCall(store.createCall(anrufFelder(tenantId)).id),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM call WHERE tenant_id = $1", [tenantId]),
  },
  {
    name: "der Anspruch auf einen ausgehenden Anruf,",
    schreibt: "call",
    ohneAnruf: true,
    starte: ({ store, tenantId }) =>
      store.beanspruecheAnruf({
        felder: anrufFelder(tenantId),
        tenantId,
        platz: { tenantId, weg: "telnyx", hoechstzahlKunde: 5 },
        wartet: false,
        pruefe: async () => null,
        messung: { stoppeSperre: () => {}, teil: (_name, lauf) => lauf() },
      }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM call WHERE tenant_id = $1", [tenantId]),
  },
  {
    name: "die Annahme eines eingehenden Anrufs,",
    schreibt: "call",
    ohneAnruf: true,
    starte: nimmEingehendAn,
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM call WHERE tenant_id = $1", [tenantId]),
  },
  {
    name: "das Ende eines Anrufs,",
    liestDavor: "call",
    schreibt: "call",
    starte: ({ store, callId }) => store.endCallRecord(callId, "completed"),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND status = 'completed'", [callId]),
  },
  {
    name: "die Gesprächskennung eines Anrufs,",
    schreibt: "call",
    starte: ({ store, callId, stand }) => store.bindInboundElConversation(callId, { conversationId: `conv_${callId}`, nowIso: ZEITPUNKT, stand }).dauerhaft,
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND elevenlabs_conversation_id = 'conv_' || id", [callId]),
  },
  {
    name: "der Vermerk einer Rückfrage-Abfrage,",
    schreibt: "call",
    starte: ({ store, callId }) => store.noteConsultPoll(callId),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND consult_polled_at_ms > 0", [callId]),
  },
  {
    name: "die Höchstdauer eines Anrufs,",
    schreibt: "anruf_frist",
    starte: ({ store, callId, tenantId }) => store.setzeHoechstdauerFrist({ callId, tenantId, faelligAt: FRIST_FAELLIG, maxDurationS: 600 }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'hoechstdauer'", [callId]),
  },
  {
    name: "eine abgerechnete Sprachminute,",
    schreibt: "usage_event",
    starte: ({ store, callId, tenantId }) =>
      store.recordUsageEventBestaetigt({ id: `ue_voice_${callId}`, tenantId, callId, kind: USAGE_EVENT_KIND.VOICE_MINUTE, quantity: 1, costCents: 0, occurredAt: ZEITPUNKT }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM usage_event WHERE call_id = $1", [callId]),
  },
  {
    name: "der Zeichenzähler der Sprachausgabe,",
    schreibt: "platform_tts_usage",
    ohneAnruf: true,
    starte: ({ zeichenzaehler }) => zeichenzaehler.buchen(77),
    beweis: ({ sql }) => zeileDa(sql, "SELECT 1 FROM platform_tts_usage WHERE kostenstelle_zeichen = 77", []),
  },
  {
    name: "ein Aktionspunkt,",
    schreibt: "action_item",
    starte: ({ store, callId }) => store.addActionItem(callId, "Zurückrufen"),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM action_item WHERE call_id = $1", [callId]),
  },
  {
    name: "eine Meldung im Posteingang,",
    schreibt: "notification",
    starte: ({ store, callId }) => store.addNotification("Anruf beendet", "Termin steht", callId),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM notification WHERE call_id = $1", [callId]),
  },
  {
    name: "das Löschen der Daten eines Kunden,",
    schreibt: "call",
    starte: ({ store, tenantId }) => store.anrufeDesKundenLoeschen(tenantId),
    beweis: async ({ sql, tenantId }) => !(await zeileDa(sql, "SELECT 1 FROM call WHERE tenant_id = $1", [tenantId])),
  },
  {
    name: "das Löschen eines abgelaufenen Kontos,",
    schreibt: "tenant",
    vorher: ({ sql, tenantId }) =>
      sql("UPDATE tenant SET status = 'suspended', abo_zustand = 'beendet', suspended_at = $2 WHERE id = $1", [tenantId, ZEITPUNKT]).then(() => ({})),
    starte: ({ store, tenantId }) => store.kontoLoeschen(tenantId, ZEITPUNKT, store.plaetzeUndFristenLoeschen),
    beweis: async ({ sql, tenantId }) => !(await zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1", [tenantId])),
  },
];

async function kundeMitNummer({ sql, tenantId }, status) {
  const numberId = `num_${tenantId}`;
  const e164 = status === "active" ? `+4930555${String(kundenZaehler).padStart(6, "0")}` : null;
  await sql("INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ($1, $2, $3, 'telnyx', $4, 'DE')", [numberId, tenantId, e164, status]);
  return { numberId, e164 };
}

const NUMMER_IN_EINRICHTUNG = (umfeld) => kundeMitNummer(umfeld, "provisioning");
const NUMMER_AKTIV = (umfeld) => kundeMitNummer(umfeld, "active");
const gekaufteNummer = () => `+4989555${String(kundenZaehler).padStart(6, "0")}`;

const NUMMERNKAUF = {
  name: "das Aktivschalten einer gekauften Nummer,",
  schreibt: "number",
  ohneAnruf: true,
  vorher: NUMMER_IN_EINRICHTUNG,
  starte: ({ store, tenantId, numberId }) =>
    store.nummerAktivieren({ tenantId, numberId, e164: gekaufteNummer(), providerNumberId: `anbieter_${numberId}` }),
  beweis: ({ sql, numberId }) => zeileDa(sql, "SELECT 1 FROM number WHERE id = $1 AND status = 'active' AND provider_number_id = 'anbieter_' || id", [numberId]),
};

const LEITUNGSPLATZ_BELEGEN = {
  name: "das Belegen eines Leitungsplatzes für einen eingehenden Anruf,",
  schreibt: "call",
  scheitertAn: "leitungsplatz",
  ohneAnruf: true,
  starte: nimmEingehendAn,
  beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM leitungsplatz WHERE tenant_id = $1", [tenantId]),
};

const NUMMERN_SCHREIBER = [
  NUMMERNKAUF,
  {
    name: "der Anspruch auf einen Nummernkauf,",
    schreibt: "number",
    ohneAnruf: true,
    vorher: NUMMER_IN_EINRICHTUNG,
    starte: ({ store, tenantId, numberId }) => store.kaufBeanspruchen({ tenantId, numberId, lauf: "lauf_1" }),
    beweis: ({ sql, numberId }) => zeileDa(sql, "SELECT 1 FROM number WHERE id = $1 AND kauf_lauf = 'lauf_1'", [numberId]),
  },
  {
    name: "die Anforderung einer Ersatznummer,",
    schreibt: "number",
    ohneAnruf: true,
    vorher: NUMMER_AKTIV,
    starte: ({ store, tenantId, numberId }) => store.ersatzAnfordern({ tenantId, oldNumberId: numberId, lauf: "lauf_1" }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM number WHERE tenant_id = $1 AND status = 'provisioning'", [tenantId]),
  },
  {
    name: "der Auftrag zum Einrichten einer Nummer,",
    schreibt: "provisioning_job",
    ohneAnruf: true,
    vorher: NUMMER_IN_EINRICHTUNG,
    starte: ({ store, tenantId, numberId }) =>
      store.legeAuftragAn({ tenantId, numberId, idempotencyKey: `auftrag_${numberId}`, jetztIso: ZEITPUNKT }),
    beweis: ({ sql, numberId }) => zeileDa(sql, "SELECT 1 FROM provisioning_job WHERE number_id = $1", [numberId]),
  },
  {
    name: "der Stand eines Nummernauftrags,",
    schreibt: "provisioning_job",
    ohneAnruf: true,
    vorher: async (umfeld) => {
      const { numberId } = await NUMMER_IN_EINRICHTUNG(umfeld);
      const { tenantId, store } = umfeld;
      const { id: jobId } = await store.legeAuftragAn({ tenantId, numberId, idempotencyKey: `auftrag_${numberId}`, jetztIso: ZEITPUNKT });
      return { jobId };
    },
    starte: ({ store, tenantId, jobId }) => store.auftragMarkieren({ tenantId, jobId, status: "done" }),
    beweis: ({ sql, jobId }) => zeileDa(sql, "SELECT 1 FROM provisioning_job WHERE id = $1 AND status = 'done'", [jobId]),
  },
  {
    name: "das Freigeben einer Nummer,",
    schreibt: "number",
    ohneAnruf: true,
    vorher: NUMMER_AKTIV,
    starte: ({ store, tenantId, numberId, e164 }) => store.nummerFreigeben({ id: numberId, tenantId, e164 }),
    beweis: ({ sql, numberId }) => zeileDa(sql, "SELECT 1 FROM number WHERE id = $1 AND status = 'released'", [numberId]),
  },
];

const KUNDEN_SCHREIBER = [
  {
    name: "der Abo-Stand eines Kunden,",
    schreibt: "tenant",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.setTenantSubscription(tenantId, { subscriptionId: `sub_${tenantId}`, cancelAtPeriodEnd: true }),
    beweis: ({ sql, tenantId }) =>
      zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND stripe_subscription_id = 'sub_' || id AND stripe_cancel_at_period_end", [tenantId]),
  },
  {
    name: "die Stripe-Kundennummer,",
    schreibt: "tenant",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.stripeKundeSetzenFallsLeer(tenantId, `cus_${tenantId}`),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND stripe_customer_id = 'cus_' || id", [tenantId]),
  },
  {
    name: "die Sperre eines Kunden,",
    schreibt: "tenant",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.setSuspendedAtIfAbsent(tenantId),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND suspended_at IS NOT NULL", [tenantId]),
  },
  {
    name: "eine Einstellung,",
    schreibt: "settings",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.updateSettings(tenantId, { agentName: "Frieda" }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM settings WHERE tenant_id = $1 AND agent_name = 'Frieda'", [tenantId]),
  },
  {
    name: "die private Nummer,",
    schreibt: "tenant",
    ohneAnruf: true,
    vorher: ({ store, tenantId }) => anruferImFenster(store, tenantId, "+4915112340077"),
    starte: ({ store, tenantId }) => store.handyBestaetigen(tenantId, "+4915112340077"),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND private_number = '+4915112340077'", [tenantId]),
  },
  {
    name: "das Entfernen der privaten Nummer,",
    schreibt: "tenant",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.privateNummerLoeschen(tenantId),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM tenant WHERE id = $1 AND private_number IS NULL", [tenantId]),
  },
];

const BETRIEBS_SCHREIBER = [
  {
    name: "die Anrufpause der Plattform,",
    schreibt: "platform_anrufpause",
    ohneAnruf: true,
    vorher: ({ sql }) => sql("DELETE FROM platform_anrufpause").then(() => ({})),
    starte: ({ store }) => store.setzeAnrufpause(true),
    beweis: ({ sql }) => zeileDa(sql, "SELECT 1 FROM platform_anrufpause WHERE an", []),
  },
  {
    name: "der Vermerk eines Ausfalls,",
    schreibt: "outage_alert",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.ausfall.notizClaimen({ code: `ausfall:${tenantId}`, nowMs: Date.parse(ZEITPUNKT) }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM outage_alert WHERE code = 'ausfall:' || $1", [tenantId]),
  },
  {
    name: "die Bindung einer Plattformnummer,",
    schreibt: "platform_number_use",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.plattformBindungenAbgleichen([{ purpose: `zweck_${tenantId}`, e164: gekaufteNummer(), provider: "telnyx" }]),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM platform_number_use WHERE purpose = 'zweck_' || $1", [tenantId]),
  },
  {
    name: "das Ende der Sperre auf ein Stripe-Ereignis,",
    schreibt: "stripe_ereignis_register",
    ohneAnruf: true,
    sperrtSelbst: true,
    starte: ({ store, tenantId, sperren }) => store.stripeEreignisRegister.mitSchluessel(`evt_${tenantId}`, () => sperren().then(() => null)),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM stripe_ereignis_register WHERE schluessel = 'evt_' || $1 AND sperre_inhaber IS NULL", [tenantId]),
  },
  {
    name: "die Annahme eines Webhooks,",
    schreibt: "webhook_zustellung",
    ohneAnruf: true,
    vorher: ({ sql }) => sql("DELETE FROM webhook_zustellung").then(() => ({})),
    starte: ({ store, tenantId }) => store.webhookZustellung.annehmen({ anker: [`anker_${tenantId}`], callSid: tenantId }),
    beweis: ({ sql }) => zeileDa(sql, "SELECT 1 FROM webhook_zustellung", []),
  },
];

const kuendigungsmail = (tenantId, freigeben) => ({
  anlass: "kuendigung",
  tenantId,
  aboKennung: `sub_${tenantId}`,
  sprache: "de",
  planSlug: "starter",
  vertragsschlussAt: new Date(ZEITPUNKT),
  daten: {},
  freigeben,
  jetzt: new Date(ZEITPUNKT),
});

const KUNDENMAIL_SCHREIBER = [
  {
    name: "das Vormerken einer Kundenmail,",
    schreibt: "kundenmail",
    ohneAnruf: true,
    starte: ({ store, tenantId }) => store.kundenmailVormerken(kuendigungsmail(tenantId, true)),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM kundenmail WHERE tenant_id = $1", [tenantId]),
  },
  {
    name: "das Freigeben einer Kundenmail,",
    schreibt: "kundenmail",
    ohneAnruf: true,
    vorher: ({ store, tenantId }) => store.kundenmailVormerken(kuendigungsmail(tenantId, false)).then(() => ({})),
    starte: ({ store, tenantId }) => store.kundenmailFreigeben(kuendigungsmail(tenantId, true)),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM kundenmail WHERE tenant_id = $1 AND freigegeben_at IS NOT NULL", [tenantId]),
  },
  {
    name: "das Verwerfen einer Kundenmail,",
    schreibt: "kundenmail",
    ohneAnruf: true,
    vorher: ({ store, tenantId }) => store.kundenmailVormerken(kuendigungsmail(tenantId, true)).then(() => ({})),
    starte: ({ store, tenantId }) =>
      store.kundenmailVerwerfen({ thema: "kuendigung", tenantId, aboKennung: `sub_${tenantId}`, jetzt: new Date(ZEITPUNKT) }),
    beweis: ({ sql, tenantId }) => zeileDa(sql, "SELECT 1 FROM kundenmail WHERE tenant_id = $1 AND entfallen_at IS NOT NULL", [tenantId]),
  },
];

const ANRUF_SCHREIBER = [
  LEITUNGSPLATZ_BELEGEN,
  {
    name: "der Vermerk eines Wählversuchs,",
    schreibt: "anrufstart_marker",
    starte: ({ store, callId, tenantId }) => store.anrufstartMarker.setze({ callId, tenantId, jetztIso: ZEITPUNKT }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anrufstart_marker WHERE call_id = $1", [callId]),
  },
  {
    name: "der Stand des Vorspanns,",
    schreibt: "vorspann_zustand",
    starte: ({ store, callId, tenantId }) => store.vorspannZustand.anlegen({ tenantId, callId, token: "marke", text: "Guten Tag", ttlMs: 600_000 }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM vorspann_zustand WHERE call_id = $1", [callId]),
  },
  {
    name: "eine Frist des Vorspanns,",
    schreibt: "anruf_frist",
    vorher: ({ store, callId, tenantId }) => store.vorspannZustand.anlegen({ tenantId, callId, token: "marke", text: "Guten Tag", ttlMs: 600_000 }),
    starte: ({ store, callId, tenantId }) => store.setzeVorspannFrist({ tenantId, callId, frist: "klingel", faelligAt: FRIST_FAELLIG }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'klingel'", [callId]),
  },
  {
    name: "der Einkaufspreis eines Anrufs,",
    schreibt: "anruf_kosten",
    starte: ({ store, callId, tenantId }) =>
      store.anrufkosten.ablegen({ callId, tenantId, elevenlabsMikroUsd: 1, elevenlabsLoeschenOffen: false }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_kosten WHERE call_id = $1", [callId]),
  },
  {
    name: "der von Telnyx gemeldete Betrag eines Anrufs,",
    schreibt: "anruf_telnyx_kosten",
    starte: ({ store, callId, tenantId }) => store.anrufkosten.telnyxAblegen({ callId, tenantId, betraege: [{ bein: "cc_a", kostenMikroUsd: 42_100 }] }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_telnyx_kosten WHERE call_id = $1 AND kosten_mikro_usd = 42100", [callId]),
  },
  {
    name: "der Vermerk, dass ein Telnyx-Betrag fehlt,",
    schreibt: "call",
    starte: ({ store, callId, tenantId }) => store.anrufkosten.telnyxFehltVermerken({ callId, tenantId }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND telnyx_kosten_fehlen_gemeldet_am IS NOT NULL", [callId]),
  },
  {
    name: "der Vermerk, dass ein ElevenLabs-Betrag fehlt,",
    schreibt: "call",
    vorher: ({ sql, callId }) => sql("UPDATE call SET answered_at = $2, elevenlabs_conversation_id = 'conv_ohne_betrag' WHERE id = $1", [callId, ZEITPUNKT]).then(() => ({})),
    starte: ({ store, callId, tenantId }) => store.anrufkosten.elevenlabsFehltVermerken({ callId, tenantId }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND elevenlabs_kosten_fehlen_gemeldet_am IS NOT NULL", [callId]),
  },
  {
    name: "der Vermerk, dass das Gespräch bei ElevenLabs gelöscht ist,",
    schreibt: "anruf_kosten",
    vorher: ({ store, callId, tenantId }) =>
      store.anrufkosten.ablegen({ callId, tenantId, elevenlabsMikroUsd: 1, elevenlabsLoeschenOffen: true }).then(() => ({})),
    starte: ({ store, callId, tenantId }) => store.anrufkosten.gespraechGeloescht({ callId, tenantId }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM anruf_kosten WHERE call_id = $1 AND NOT elevenlabs_loeschen_offen", [callId]),
  },
  {
    name: "die Übernahme eines Anrufs von einer anderen Instanz,",
    schreibt: "call",
    vorher: ({ sql, callId }) => sql("UPDATE call SET instanz = 'andere' WHERE id = $1", [callId]).then(() => ({})),
    starte: ({ store, callId, tenantId }) => store.uebernimmAnruf({ callId, tenantId, alt: "andere" }),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND instanz <> 'andere'", [callId]),
  },
  {
    name: "der Vermerk, dass eine Rückfrage zugestellt ist,",
    schreibt: "call",
    vorher: ({ sql, callId }) => sql(`UPDATE call SET consults = '[{"id":"frage_1","status":"open"}]' WHERE id = $1`, [callId]).then(() => ({})),
    starte: ({ store, callId, tenantId }) => store.zustellungSchreiben(callId, tenantId, "frage_1"),
    beweis: ({ sql, callId }) => zeileDa(sql, "SELECT 1 FROM call WHERE id = $1 AND consults->0->>'askDeliveredAt' <> ''", [callId]),
  },
];

async function starteSchreiber(t, lage, { scheitert = false, ...fall }) {
  const kunde = fall.ohneAnruf ? { tenantId: await neuerKunde(lage) } : await kundeMitAnruf(lage);
  const umfeld = { ...lage, ...kunde };
  Object.assign(umfeld, await fall.vorher?.(umfeld));
  if (scheitert && fall.scheitertAn) await stoereDatenbank(t, lage.sql, { tabelle: fall.scheitertAn, bei: "INSERT" });
  const beimLesen = !scheitert && fall.liestDavor;
  const gesperrt = Promise.withResolvers();
  const sperren = async () => gesperrt.resolve(await halteTabelleAn(t, lage, beimLesen ? { tabelle: beimLesen, auch: "lesen" } : { tabelle: fall.schreibt }));
  if (!fall.sperrtSelbst) await sperren();
  const vorgang = fall.starte({ ...umfeld, sperren });
  const ende = Promise.allSettled([vorgang]);
  const halt = await gesperrt.promise;
  await bisAngehalten(halt, vorgang);
  return { weiter: halt.weiter, scheitern: fall.scheitertAn ? halt.weiter : halt.scheitern, ende, beweis: () => fall.beweis(umfeld) };
}

const [VERBRAUCH, TRANSKRIPT] = SCHREIBER;

async function beimSignalLaufende(t, lage, schreiber) {
  for (const fall of schreiber) {
    await t.test(`läuft beim SIGTERM noch ${fall.name}${fall.liestDavor ? " und zwar beim Lesen des Anrufs davor," : ""} dann endet Hermes erst danach mit Exit 0, und es steht in der Datenbank`, FALL_GRENZE, async (t) => {
      const { weiter, ende, beweis } = await starteSchreiber(t, lage, fall);
      const lauf = abschalten(lage, { beweis });
      await lauf.wartetAufSchreiben;
      await datenbankAntwortetWeiter(lage);
      const zuFrueh = lauf.exit?.code;
      await weiter();
      await ende;
      await lauf.beendet;

      assert.equal(zuFrueh, undefined, `Hermes endete mit Exit ${zuFrueh}, bevor ${fall.name} zu Ende war`);
      pruefeExit0(lauf);
      assert.equal(await lauf.exit.stand, true, "beim Exit steht das Ergebnis in der Datenbank");
    });

    await t.test(`scheitert nach dem SIGTERM ${fall.name} dann endet Hermes mit Exit 1`, FALL_GRENZE, async (t) => {
      const { scheitern, ende } = await starteSchreiber(t, lage, { ...fall, scheitert: true });
      const lauf = abschalten(lage);
      await lauf.wartetAufSchreiben;
      await scheitern();
      await ende;
      await lauf.beendet;

      pruefeExit1(lauf);
    });
  }
}

async function vorOderWaehrendDesStoppens(t, lage) {
  for (const fall of [VERBRAUCH, TRANSKRIPT]) {
    await t.test(`scheitert ${fall.name} während noch eine Anfrage offen ist, dann Exit 1`, FALL_GRENZE, async (t) => {
      const { scheitern, ende } = await starteSchreiber(t, lage, { ...fall, scheitert: true });
      const anfrage = offeneAnfrage();
      const lauf = abschalten(lage, { httpServer: anfrage.httpServer, vorSignal: anfrage.eintreffen });
      await scheitern();
      await ende;
      await datenbankAntwortetWeiter(lage);
      assert.equal(lauf.exit, null, "Testaufbau: die offene Anfrage hält das Abschalten noch auf");
      anfrage.beenden();
      await lauf.beendet;

      pruefeExit1(lauf);
    });

    await t.test(`scheitert ${fall.name} während die Warteschlange noch stoppt, dann Exit 1`, FALL_GRENZE, async (t) => {
      const { scheitern, ende } = await starteSchreiber(t, lage, { ...fall, scheitert: true });
      const gestoppt = Promise.withResolvers();
      const lauf = abschalten(lage, { stopQueue: () => gestoppt.promise });
      await scheitern();
      await ende;
      await datenbankAntwortetWeiter(lage);
      assert.equal(lauf.exit, null, "Testaufbau: die Warteschlange hält das Abschalten noch auf");
      gestoppt.resolve(true);
      await lauf.beendet;

      pruefeExit1(lauf);
    });

    await t.test(`scheiterte schon vor dem SIGTERM ${fall.name} danach aber nichts mehr, dann Exit 0`, FALL_GRENZE, async (t) => {
      const { scheitern, ende } = await starteSchreiber(t, lage, { ...fall, scheitert: true });
      await scheitern();
      await ende;
      const lauf = abschalten(lage);
      await lauf.beendet;

      pruefeExit0(lauf);
    });
  }
}

async function sonderfaelle(t, lage) {
  await t.test("beginnt während des Wartens ein weiterer Schreibvorgang, wartet Hermes auch auf ihn", FALL_GRENZE, async (t) => {
    const { tenantId, callId } = await kundeMitAnruf(lage);
    const erster = await starteSchreiber(t, lage, VERBRAUCH);
    const lauf = abschalten(lage, { beweis: () => TRANSKRIPT.beweis({ ...lage, callId }) });
    await lauf.wartetAufSchreiben;
    await datenbankAntwortetWeiter(lage);
    const halt = await halteTabelleAn(t, lage, { tabelle: "call", auch: "lesen" });
    const zweiter = TRANSKRIPT.starte({ ...lage, tenantId, callId });
    await bisAngehalten(halt, zweiter);
    await erster.weiter();
    await erster.ende;
    await datenbankAntwortetWeiter(lage);
    const zuFrueh = lauf.exit?.code;
    await halt.weiter();
    await zweiter;
    await lauf.beendet;

    assert.equal(zuFrueh, undefined, "Hermes endete, bevor die später begonnene Transkriptzeile geschrieben war");
    pruefeExit0(lauf);
    assert.equal(await lauf.exit.stand, true, "die später begonnene Transkriptzeile steht beim Exit in der Datenbank");
  });

  await t.test("beginnt eine offene Anfrage erst nach dem SIGTERM zu schreiben und scheitert damit, dann endet Hermes mit Exit 1", FALL_GRENZE, async (t) => {
    const anfrage = offeneAnfrage();
    const lauf = abschalten(lage, { httpServer: anfrage.httpServer, vorSignal: anfrage.eintreffen });
    const { scheitern, ende } = await starteSchreiber(t, lage, { ...VERBRAUCH, scheitert: true });
    await scheitern();
    await ende;
    assert.equal(lauf.exit, null, "Testaufbau: die offene Anfrage hält das Abschalten noch auf");
    anfrage.beenden();
    await lauf.beendet;

    pruefeExit1(lauf);
  });

  await t.test("scheitert nach dem SIGTERM nur ein Lesen, dann ging nichts verloren, und Hermes endet mit Exit 0", FALL_GRENZE, async (t) => {
    const tenantId = await neuerKunde(lage);
    const halt = await halteTabelleAn(t, lage, { tabelle: "usage", auch: "lesen" });
    const gelesen = lage.store.usageOf(tenantId);
    await bisAngehalten(halt, gelesen);
    const lauf = abschalten(lage);
    await halt.scheitern();
    await assert.rejects(gelesen);
    await lauf.beendet;

    pruefeExit0(lauf);
  });

  await t.test("scheitert beim Anlegen nach dem SIGTERM nur der Anrufzähler, dann steht der Anruf in der Datenbank, und Hermes endet mit Exit 1", FALL_GRENZE, async (t) => {
    const tenantId = await neuerKunde(lage);
    const halt = await halteTabelleAn(t, lage, { tabelle: "usage" });
    const { id: callId } = lage.store.createCall(anrufFelder(tenantId));
    const angelegt = lage.store.persistCall(callId);
    await bisAngehalten(halt, angelegt);
    const lauf = abschalten(lage);
    await lauf.wartetAufSchreiben;
    await halt.scheitern();
    await assert.doesNotReject(angelegt, "der Anruf gilt trotz des verlorenen Zählers als angelegt");
    await lauf.beendet;

    pruefeExit1(lauf);
    assert.equal(await zeileDa(lage.sql, "SELECT 1 FROM call WHERE id = $1", [callId]), true, "der Anruf selbst ist angelegt");
  });
}

async function gleichzeitigesLoeschen(t, lage) {
  await t.test("werden zwei Kunden gleichzeitig gelöscht, während ein fremder Schreibvorgang scheitert, dann sind beide danach gelöscht", FALL_GRENZE, async (t) => {
    const kunden = [await kundeMitAnruf(lage), await kundeMitAnruf(lage)];
    const fremder = await starteSchreiber(t, lage, { ...TRANSKRIPT, scheitert: true });
    const loeschungen = Promise.all(kunden.map(({ tenantId }) => lage.store.anrufeDesKundenLoeschen(tenantId)));
    const ergebnis = Promise.allSettled([loeschungen]);
    await datenbankAntwortetWeiter(lage);
    await fremder.scheitern();
    await fremder.ende;
    const [{ status, value, reason }] = await ergebnis;

    assert.equal(status, "fulfilled", `der Fehler eines fremden Kunden bricht das Löschen nicht ab: ${reason?.message}`);
    assert.deepEqual(value.map(({ calls }) => calls), [1, 1]);
    const { rowCount } = await lage.sql("SELECT 1 FROM call WHERE tenant_id = ANY($1)", [kunden.map(({ tenantId }) => tenantId)]);
    assert.equal(rowCount, 0, "von beiden Kunden bleibt kein Anruf zurück");
  });
}

const LESER = [
  { name: "der Einstellungen eines Kunden", tabelle: "settings", starte: ({ store, tenantId }) => store.kunde(tenantId) },
  { name: "des Abo-Stands", tabelle: "tenant", starte: ({ store, tenantId }) => store.aboGelesen(tenantId) },
  { name: "der Nummern eines Kunden", tabelle: "number", starte: ({ store, tenantId }) => store.nummernbildVon(tenantId) },
  { name: "des Kalenders", tabelle: "calendar_event", starte: ({ store, tenantId }) => store.getCalendar(tenantId) },
];

async function ohneVerlorenesSchreiben(t, lage) {
  for (const { name, tabelle, starte } of LESER) {
    await t.test(`scheitert nach dem SIGTERM nur das Lesen ${name}, dann ging nichts verloren, und Hermes endet mit Exit 0`, FALL_GRENZE, async (t) => {
      const tenantId = await neuerKunde(lage);
      const halt = await halteTabelleAn(t, lage, { tabelle, auch: "lesen" });
      const gelesen = starte({ ...lage, tenantId });
      await bisAngehalten(halt, gelesen);
      const lauf = abschalten(lage);
      await halt.scheitern();
      await assert.rejects(gelesen);
      await lauf.beendet;

      pruefeExit0(lauf);
    });
  }
}

async function aufeinanderfolgendeBuchungen(t, lage) {
  await t.test("läuft beim SIGTERM die erste von zwei aufeinanderfolgenden Buchungen eines KI-Verbrauchs, stehen beim Exit beide in der Datenbank", FALL_GRENZE, async (t) => {
    const { tenantId, callId } = await kundeMitAnruf(lage);
    const halt = await halteTabelleAn(t, lage, { tabelle: "usage" });
    const { model, ...tokens } = TOKENS;
    const gebucht = lage.bookTokenUsage({ tenantId, callId, usage: { ...tokens, billingModelId: model } });
    await bisAngehalten(halt, gebucht);
    const beweis = () => zeileDa(lage.sql, "SELECT 1 FROM usage_event WHERE call_id = $1 AND kind = 'ai_token'", [callId]);
    const lauf = abschalten(lage, { beweis });
    await lauf.wartetAufSchreiben;
    await halt.weiter();
    await lauf.beendet;
    await gebucht;

    pruefeExit0(lauf);
    assert.equal(await lauf.exit.stand, true, "beim Exit steht auch die zweite Buchung, das Verbrauchsereignis, in der Datenbank");
  });
}

async function verschluckterFehler(t, lage) {
  await t.test("scheitert nach dem SIGTERM das Belegen eines Leitungsplatzes, sieht der Aufrufer keinen Fehler, Hermes endet aber mit Exit 1", FALL_GRENZE, async (t) => {
    const { scheitern, ende } = await starteSchreiber(t, lage, { ...LEITUNGSPLATZ_BELEGEN, scheitert: true });
    const lauf = abschalten(lage);
    await lauf.wartetAufSchreiben;
    await scheitern();
    const [{ status }] = await ende;
    await lauf.beendet;

    assert.equal(status, "fulfilled", "die Annahme des eingehenden Anrufs bricht nicht am gescheiterten Belegen ab");
    pruefeExit1(lauf);
  });
}

async function nummernkaufUeberDieTeilfrist(t, lage) {
  await t.test("überschreitet ein Nummernkauf die Teilfrist der Warteschlange, endet Hermes erst mit der aktiven Nummer in der Datenbank", FALL_GRENZE, async (t) => {
    const { weiter, ende, beweis } = await starteSchreiber(t, lage, NUMMERNKAUF);
    steuereTestUhr({ art: "anhalten" });
    const lauf = abschalten(lage, { beweis, stopQueue: () => ende.then(() => true) });
    steuereTestUhr({ art: "vorstellen", ms: GESAMTFRIST_MS * 0.9 });
    await lauf.wartetAufSchreiben;
    await datenbankAntwortetWeiter(lage);
    const zuFrueh = lauf.exit?.code;
    await weiter();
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

  await beimSignalLaufende(t, lage, [...SCHREIBER, ...NUMMERN_SCHREIBER, ...KUNDEN_SCHREIBER, ...BETRIEBS_SCHREIBER, ...KUNDENMAIL_SCHREIBER, ...ANRUF_SCHREIBER]);
  await vorOderWaehrendDesStoppens(t, lage);
  await sonderfaelle(t, lage);
  await gleichzeitigesLoeschen(t, lage);
  await ohneVerlorenesSchreiben(t, lage);
  await aufeinanderfolgendeBuchungen(t, lage);
  await verschluckterFehler(t, lage);
  await nummernkaufUeberDieTeilfrist(t, lage);
});
