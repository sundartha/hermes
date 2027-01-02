import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import express from "express";

import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { config } from "../../src/config.ts";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { halteEreignisse } from "../gemeinsam/antwort-halt.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { halteDatenbankAn, hermesImSelbenProzess } from "../gemeinsam/datenbank-stoerung.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { testdatenbankAlsRolleOhneSuperuser, warteBis } from "../pg-helpers.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const KUNDE = "t_uhr_kunde";
const FREMDE_ANTWORT = "<Response>vom-anderen-Prozess</Response>";
const EIGENE_ANTWORT = "<Response>selbst-verarbeitet</Response>";
const fremdeAntwort = () => ({ status: HTTP_OK, contentType: "text/xml", body: FREMDE_ANTWORT });

Object.assign(config.store, pgSpeicherKonfiguration("postgres://uhr.invalid/hermes"));
config.auth.webhookZustellungSecret = WEBHOOK_ZUSTELLUNG_SECRET;
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);

const sql = (text, werte) => db.query(text, werte);
const { webhookZustellung: andererProzess } = await import("../../src/store/eingang.js?anderer-prozess").then(oeffneSpeicherAn);
const bindungVon = (callSid) => ({ anker: [`in:${callSid}`], callSid });

async function legeAnrufAn(callSid) {
  const call = speicher.createCall({ direction: "outbound", from: "+4930555000320", to: "+4915112349955", goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await speicher.persistCall(Object.assign(call, { twilioSid: callSid }).id);
}

function appMit(store) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(
    makeVoiceRoutes({
      store,
      config: withConfigNamespaces({
        skipTwilioSignatureCheck: true,
        machineDetection: { enabled: false, timeoutS: 25 },
        publicUrl: "https://hermes.test",
        elevenLabsInbound: { sipUser: "u", sipPassword: "p".repeat(32), begruessungslautEnabled: false },
      }),
      audit: () => {},
      voiceRender: { render: () => EIGENE_ANTWORT, turnDirectives: () => [], sayInCallVoice: () => [], followupTurnDirectives: () => [] },
      directiveSynth: { synthesizeDirectiveAudio: async (_call, directives) => directives },
      ttsStore: { takeOnce: async () => null },
      lifecycle: { reattachActiveCall: async () => ({ call: null, logUnknown: false }) },
      finishCall: () => {},
      webhookEvents,
      providerFromHeaders: () => null,
      inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
      terminateAndBillCall: async () => {},
      billThunk: () => () => {},
      startInboundNachlauf: () => {},
      inboundBridges: { armBindingDeadline: () => {} },
      vorspannAblauf: { behandle: async () => {} },
    }),
  );
  return app;
}

async function stelleZu(t, store, callSid) {
  const server = await new Promise((fertig) => {
    const srv = appMit(store).listen(0, "127.0.0.1", () => fertig(srv));
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((fertig) => server.close(fertig));
  });
  const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/voice/incoming`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallSid: callSid }).toString(),
  });
  return { status: antwort.status, text: await antwort.text() };
}

const halteLesenAn = (t) => halteDatenbankAn(t, hermesImSelbenProzess(sql), { tabelle: "webhook_zustellung", bei: "lesen" });

async function zweiteZustellung(t, { callSid, ersteSeitMs }) {
  steuereTestUhr({ art: "anhalten" });
  await legeAnrufAn(callSid);
  const { kennung } = await andererProzess.annehmen(bindungVon(callSid));
  await sql("UPDATE webhook_zustellung SET angenommen_um = now() - make_interval(secs => $1) WHERE kennung = $2", [ersteSeitMs / 1000, kennung]);
  const gelesen = await halteLesenAn(t);
  await gelesen.freigeben();
  const ereignisse = new EventEmitter();
  const zustand = { beantwortet: false };
  const antwort = stelleZu(t, speicher, callSid).finally(() => {
    zustand.beantwortet = true;
    ereignisse.emit("aenderung");
  });
  antwort.catch(() => null);

  async function liestWeiter(mal) {
    const bisher = await gelesen.halte();
    await warteBis(t, { quellen: [halteEreignisse, ereignisse] }, async () => zustand.beantwortet || (await gelesen.halte()) >= bisher + mal);
  }

  return {
    kennung,
    antwort,
    beantwortet: () => zustand.beantwortet,
    wartet: () => liestWeiter(3),
    antwortetOhneWeitereZeit: () => liestWeiter(20),
    async nach(ms) {
      steuereTestUhr({ art: "vorstellen", ms });
      await liestWeiter(4);
    },
  };
}

const EIGENE = { status: HTTP_OK, text: EIGENE_ANTWORT };
const FREMDE = { status: HTTP_OK, text: FREMDE_ANTWORT };

test("Doppelte Zustellung, die erste läuft seit 5 s und wird nie fertig: Die zweite ist nach 9 s noch offen und antwortet nach 10 s selbst", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zweite = await zweiteZustellung(t, { callSid: "CA_uhr_nie_fertig", ersteSeitMs: 5_000 });
  await zweite.wartet();
  await zweite.nach(9_000);
  assert.equal(zweite.beantwortet(), false, "nach 9 s");
  await zweite.nach(1_000);
  await zweite.antwortetOhneWeitereZeit();
  assert.equal(zweite.beantwortet(), true, "nach 10 s");
  assert.deepEqual(await zweite.antwort, EIGENE);
});

test("Doppelte Zustellung, die erste wird nach 3 s fertig: Die zweite bekommt deren Antwort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callSid = "CA_uhr_fertig";
  const zweite = await zweiteZustellung(t, { callSid, ersteSeitMs: 5_000 });
  await zweite.wartet();
  await zweite.nach(3_000);
  await andererProzess.beantworten(zweite.kennung, bindungVon(callSid), fremdeAntwort());
  assert.deepEqual(await zweite.antwort, FREMDE);
});

test("Zwei gleichzeitige Zustellungen, die erste wird erst nach 13,6 s fertig: Die zweite bekommt deren Antwort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callSid = "CA_uhr_spaet_fertig";
  const zweite = await zweiteZustellung(t, { callSid, ersteSeitMs: 0 });
  await zweite.wartet();
  await zweite.nach(13_600);
  await andererProzess.beantworten(zweite.kennung, bindungVon(callSid), fremdeAntwort());
  assert.deepEqual(await zweite.antwort, FREMDE);
});

test("Doppelte Zustellung, die erste läuft seit fast 15 s: Die zweite wird sofort beantwortet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zweite = await zweiteZustellung(t, { callSid: "CA_uhr_fast_abgelaufen", ersteSeitMs: 14_900 });
  await zweite.antwortetOhneWeitereZeit();
  assert.equal(zweite.beantwortet(), true, "ohne dass Zeit vergeht");
  assert.deepEqual(await zweite.antwort, EIGENE);
});

test("Doppelte Zustellung, ein anderer Prozess übernimmt die erste und beantwortet sie: Seine Antwort geht hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callSid = "CA_uhr_uebernommen";
  const zweite = await zweiteZustellung(t, { callSid, ersteSeitMs: 5_000 });
  await zweite.wartet();
  const uebernommen = await andererProzess.uebernehmen(zweite.kennung, bindungVon(callSid));
  await andererProzess.beantworten(uebernommen.kennung, bindungVon(callSid), fremdeAntwort());
  assert.deepEqual(await zweite.antwort, FREMDE);
});

test("Doppelte Zustellung, das Lesen der ersten Antwort scheitert an der Datenbank, die Antwort liegt aber vor: Die zweite bekommt sie sofort", { timeout: ZEITGRENZE_MS }, async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const webhookZustellung = {
    annehmen: async () => ({ eigen: false, kennung: "k1", alterMs: 5_000 }),
    lies: async () => {
      throw new Error("Connection terminated unexpectedly");
    },
    uebernehmen: async () => ({ eigen: false, kennung: "k3", alterMs: 0, antwort: fremdeAntwort() }),
    freigeben: async () => undefined,
    beantworten: async () => undefined,
  };
  assert.deepEqual(await stelleZu(t, { webhookZustellung, leseCallUngebunden: async () => null }, "CA_uhr_lesefehler"), FREMDE);
});
