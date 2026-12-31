import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { mcpPost, postTelnyxIncoming, readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { ERSTER_ABRUF_NACH_MS } from "../anrufe/welt-nach-auflegen.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { isoVor } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_ZAHLUNG_NOETIG = 402;
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_TAG = 86_400;

const KUNDE = "tenant-ende-sperrt";
const KUNDE_SUB = "sub-ende-sperrt";
const KUNDEN_NUMMER = "+4915110000081";
const ANRUFER = "+4915199999981";
const ZIEL = "+4915112345678";
const ERSTER_ANRUF = "call_ende_sperrt_erster";
const KONVERSATION = "conv_ende_sperrt";
const SITZUNG = "sitzung-ende-sperrt";

const KONTINGENT = 1;
const GESPRAECH_S = 60;
const PERIODE_SEIT_TAGEN = 5;

const ABSAGE = LOCALES.en.budgetExhaustedHangup;
const KONVERSATION_PFAD = `/v1/convai/conversations/${KONVERSATION}`;

const KOPIE_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";
const ANRUF_SQL = "SELECT status, billed_at, auswertung FROM call WHERE id = $1";
const ANRUFE_DES_KUNDEN_SQL = "SELECT id FROM call WHERE tenant_id = $1 ORDER BY id";
const EREIGNISSE_SQL = `SELECT id, kind, quantity::int AS quantity, cost_cents::int AS cost_cents
  FROM usage_event WHERE call_id = $1 ORDER BY id`;

const sekundenVor = (tage) =>
  Math.floor(Date.parse(isoVor(tage * SEKUNDEN_JE_TAG)) / MS_JE_SEKUNDE);

function bestand() {
  const abgehoben = isoVor(GESPRAECH_S);
  const saat = seedState({
    settings: { allowSummaries: false },
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      {
        id: KUNDE,
        status: "active",
        idpSubject: KUNDE_SUB,
        ownerName: "Kunde",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: sekundenVor(PERIODE_SEIT_TAGEN),
      },
    ],
    numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDEN_NUMMER })],
    profiles: { [KUNDE]: { maxCallsPerHour: null } },
    calls: [
      seedCall({
        id: ERSTER_ANRUF,
        tenantId: KUNDE,
        direction: "inbound",
        provider: "telnyx",
        from: ANRUFER,
        to: KUNDEN_NUMMER,
        twilioSid: "v3:ende-sperrt-traeger",
        startedAt: abgehoben,
        answeredAt: abgehoben,
        maxDurationS: GESPRAECH_S,
        costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
        elevenlabsConversationId: KONVERSATION,
        elBoundAt: abgehoben,
      }),
    ],
  });
  return saat;
}

async function starteElAttrappe() {
  const gehalten = [];
  const ereignisse = new EventEmitter();
  const attrappe = await starteAttrappe((req, res) => {
    req.resume();
    if (req.method === "GET" && req.url.startsWith(KONVERSATION_PFAD)) {
      gehalten.push(res);
      ereignisse.emit("aenderung");
      return;
    }
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end("{}");
  });
  const freigeben = () => {
    for (const res of gehalten.splice(0)) {
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify(CONVERSATION_DONE_WITH_ANALYSIS));
    }
  };
  return {
    url: attrappe.url,
    ereignisse,
    gehalten: () => gehalten.length,
    freigeben,
    schliessen: async () => {
      freigeben();
      await attrappe.close();
    },
  };
}

async function endetMitGehaltenemAbruf(t, srv, el) {
  await srv.warteBis(t, async () => (await ersterAnrufBei(srv)).status !== "active");
  await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
  await srv.warteBis(t, () => el.gehalten() > 0, [el.ereignisse]);
}

const EIN_EREIGNIS_DES_ENDES = [
  { id: `ue_voice_${ERSTER_ANRUF}`, kind: "voice_minute", quantity: KONTINGENT, cost_cents: 0 },
];

async function ersterAnrufBei(srv) {
  const { rows } = await srv.sql(ANRUF_SQL, [ERSTER_ANRUF]);
  return rows[0];
}

const selbstbedienungsUmgebung = (el) => ({
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.ende-sperrt.invalid",
  MINUTEN_STARTER: String(KONTINGENT),
  ELEVENLABS_API_BASE: el.url,
  ELEVENLABS_API_KEY: "test-key",
  FRISTEN_TAKT_MS: "40",
});

async function beendetMitGehaltenemErgebnis(t, srv, el) {
  await endetMitGehaltenemAbruf(t, srv, el);
  const beimEnde = (await srv.sql(EREIGNISSE_SQL, [ERSTER_ANRUF])).rows;
  assert.deepEqual(beimEnde, EIN_EREIGNIS_DES_ENDES, "Vorbedingung: das Ende der Wache hat die Minute gebucht");
  assert.equal(
    (await ersterAnrufBei(srv)).auswertung,
    "offen",
    "Vorbedingung: das Ergebnis bei ElevenLabs steht aus",
  );
}

async function meldeKundenAn(srv) {
  await srv.sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'owner')", [
    KUNDE_SUB,
    KUNDE,
    "kunde@ende-sperrt.invalid",
  ]);
  await srv.sql(
    "INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')",
    [SITZUNG, KUNDE_SUB, KUNDE],
  );
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(SITZUNG, WEB_SITZUNGS_GEHEIMNIS))}`;
}

const AUSGEHENDER_AUFTRAG = {
  to: ZIEL,
  objective: "Termin vereinbaren",
  opening_sentence: "Here's what I'm calling about: Termin vereinbaren.",
  language: "en",
};

let idp;
let elAttrappe;
let hermes;

before(async (t) => {
  idp = await startIdp();
  elAttrappe = await starteElAttrappe();
  hermes = await starteHermesAufTestdatenbank({
    env: { ...selbstbedienungsUmgebung(elAttrappe), ALLOWED_NUMBERS: ZIEL, MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer },
    seed: bestand(),
  });
  await beendetMitGehaltenemErgebnis(t, hermes, elAttrappe);
  await hermes.sql(KOPIE_SETZEN_SQL, [KUNDE, "aktiv"]);
});

after(async () => {
  elAttrappe?.freigeben();
  await hermes?.stop();
  await elAttrappe?.schliessen();
  await idp?.close();
});

async function nurDerErsteAnrufSteht(meldung) {
  assert.deepEqual((await hermes.sql(ANRUFE_DES_KUNDEN_SQL, [KUNDE])).rows, [{ id: ERSTER_ANRUF }], meldung);
  assert.equal((await ersterAnrufBei(hermes)).auswertung, "offen", "Vorbedingung: das Gesprächsergebnis bei ElevenLabs stand während der Prüfung noch aus");
}

test(
  "Kontingentanzeige: direkt nach dem Ende zeigt die Selbstbedienung die Minute des Anrufs als verbraucht, auch solange das Ergebnis bei ElevenLabs aussteht",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const cookie = await meldeKundenAn(hermes);

    const antwort = await abrufMitFrist(`${hermes.localUrl}/api/self-service/state`, { headers: { cookie } });

    assert.equal(antwort.status, HTTP_OK);
    const { quota } = await antwort.json();
    assert.deepEqual(
      { usedMinutes: quota.usedMinutes, remainingMinutes: quota.remainingMinutes, exhausted: quota.exhausted },
      { usedMinutes: 1, remainingMinutes: 0, exhausted: true },
      "die letzte Restminute ist mit dem Ende des Anrufs verbraucht",
    );
    await nurDerErsteAnrufSteht("die Anzeige legt keinen Anruf an");
  },
);

test(
  "Tür: ein eingehender Anruf direkt nach dem Ende des Anrufs mit der letzten Restminute hört die Absage, es entsteht keine Anrufzeile",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const antwort = await postTelnyxIncoming(hermes, { callSid: "CA-ende-sperrt-zweiter", from: ANRUFER, to: KUNDEN_NUMMER });

    assert.equal(antwort.status, HTTP_OK);
    const texml = await antwort.text();
    assert.ok(texml.includes(ABSAGE), `ohne Restminuten erwartet die Ansage budgetExhaustedHangup, bekommen:\n${texml}`);
    assert.doesNotMatch(texml, /<Dial\b/, "es wird nicht durchgestellt");
    await nurDerErsteAnrufSteht("es entsteht keine zweite Anrufzeile");
  },
);

test(
  "Ausgehend über das MCP-Werkzeug: direkt nach dem Ende des Anrufs mit der letzten Restminute lehnt place_call wegen aufgebrauchter Minuten ab, es entsteht keine Anrufzeile",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const token = await idp.sign({ sub: KUNDE_SUB });

    const ergebnis = await readToolResult(await mcpPost(`${hermes.localUrl}/mcp`, token, toolCall("place_call", AUSGEHENDER_AUFTRAG)));

    assert.equal(ergebnis.isError, true, "das MCP-Werkzeug lehnt ohne Restminuten ab");
    assert.match(ergebnis.content.map((teil) => teil.text).join("\n"), /minute/i, "der Grund der Ablehnung sind die Minuten");
    await nurDerErsteAnrufSteht("es entsteht kein ausgehender Anruf");
  },
);

test(
  "Ausgehend über die API: direkt nach dem Ende des Anrufs mit der letzten Restminute antwortet POST /api/calls 402 minutes, es entsteht keine Anrufzeile",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const antwort = await abrufMitFrist(`${hermes.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Identity": KUNDE_SUB },
      body: JSON.stringify(AUSGEHENDER_AUFTRAG),
    });

    assert.deepEqual({ status: antwort.status, error: (await antwort.json()).error }, { status: HTTP_ZAHLUNG_NOETIG, error: "minutes" });
    await nurDerErsteAnrufSteht("es entsteht kein ausgehender Anruf");
  },
);

async function kontingentImSpiegel(srv, cookie) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/self-service/state`, { headers: { cookie } });
  assert.equal(antwort.status, HTTP_OK);
  const { quota } = await antwort.json();
  return quota.usedMinutes;
}

test(
  "Genau einmal gebucht: kommt nach dem gebuchten Ende noch eine Status-Meldung und scheitert der Abschluss zweimal, bleibt es bei einem Ereignis mit der Menge des Endes; danach ist der Anruf abgerechnet",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const el = await starteElAttrappe();
    t.after(() => el.schliessen());
    let srv;
    const vorStart = [];
    const vorUndNachDemStart = async (text, werte = []) => (srv ? srv.sql(text, werte) : vorStart.push({ text, werte }));
    const abschluss = await stoereDatenbank(t, vorUndNachDemStart, {
      tabelle: "call",
      bei: "UPDATE",
      wenn: `NEW.id = '${ERSTER_ANRUF}' AND NEW.billed_at IS NOT NULL AND OLD.billed_at IS NULL`,
    });
    srv = await starteHermesAufTestdatenbank({ env: selbstbedienungsUmgebung(el), seed: bestand(), vorStart });
    t.after(() => srv.stop());
    const abgerechnet = async () => (await ersterAnrufBei(srv)).billed_at;
    await beendetMitGehaltenemErgebnis(t, srv, el);
    const cookie = await meldeKundenAn(srv);

    const meldung = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ERSTER_ANRUF}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallStatus: "completed" }).toString(),
    });
    assert.equal(meldung.status, HTTP_OK);
    el.freigeben();
    await srv.warteBis(t, async () => (await abschluss.treffer()) >= 2);

    assert.deepEqual(
      (await srv.sql(EREIGNISSE_SQL, [ERSTER_ANRUF])).rows,
      EIN_EREIGNIS_DES_ENDES,
      "Status-Meldung, gescheiterter Abschluss und Nachholrunde legen kein zweites Ereignis an und ändern die Menge nicht",
    );
    assert.equal(await kontingentImSpiegel(srv, cookie), KONTINGENT, "der Spiegel zählt die Minute des Anrufs genau einmal");
    assert.equal(await abgerechnet(), null, "Vorbedingung: der Abschluss ist bisher gescheitert");

    await abschluss.beheben();
    await srv.warteBis(t, async () => Boolean(await abgerechnet()));

    assert.deepEqual(
      (await srv.sql(EREIGNISSE_SQL, [ERSTER_ANRUF])).rows,
      EIN_EREIGNIS_DES_ENDES,
      "settleBilling aus der Nachholliste legt kein zweites Ereignis an und ändert die Menge nicht",
    );
    assert.equal(
      await kontingentImSpiegel(srv, cookie),
      KONTINGENT,
      "nach settleBilling zählt der Spiegel der Instanz, die das Ende geschrieben hat, die Minute genau einmal",
    );
  },
);

test(
  "Genau einmal gebucht: startet Hermes neu, während das Ergebnis eines gebuchten Anrufs aussteht, ist er abgeschlossen, und es entsteht kein zweites Ereignis",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const el = await starteElAttrappe();
    t.after(() => el.schliessen());
    const erste = await starteHermesAufTestdatenbank({ env: selbstbedienungsUmgebung(el), seed: bestand() });
    let srv = erste;
    t.after(() => srv.stop());
    await beendetMitGehaltenemErgebnis(t, erste, el);
    const cookie = await meldeKundenAn(erste);

    await uhrVorstellen(erste, ERSTER_ABRUF_NACH_MS);
    srv = await erste.neustart();
    await srv.warteBis(t, async () => Boolean((await ersterAnrufBei(srv)).billed_at));

    assert.deepEqual(
      (await srv.sql(EREIGNISSE_SQL, [ERSTER_ANRUF])).rows,
      EIN_EREIGNIS_DES_ENDES,
      "der Nachbuchlauf legt kein zweites Ereignis an und ändert die Menge nicht",
    );
    assert.equal(await kontingentImSpiegel(srv, cookie), KONTINGENT, "der Spiegel zählt die Minute des Anrufs genau einmal");
  },
);
