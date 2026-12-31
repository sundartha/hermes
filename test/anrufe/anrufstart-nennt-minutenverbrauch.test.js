import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { preislisteSaat } from "../gemeinsam/preisliste-saat.js";
import { beinLegtAuf, gespraechVerbinden, vorspannMandanten, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { mcpPost, readToolResult, seedState, startIdp, toolCall, withFetch } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const DEUTSCHES_HANDY_FAKTOR_1 = "+4915112345678";
const ITALIENISCHES_HANDY_FAKTOR_3 = "+393331234567";
const SPANISCHES_HANDY_FAKTOR_3 = "+34612345678";
const FRANZOESISCHES_HANDY_FAKTOR_5 = "+33612345678";
const PREISE_MIKRO_USD = [
  { land: "DE", zielvorwahl: "491511", mikroUsd: 40_100 },
  { land: "IT", zielvorwahl: "39333", mikroUsd: 250_100 },
  { land: "ES", zielvorwahl: "34612", mikroUsd: 250_100 },
  { land: "FR", zielvorwahl: "33612", mikroUsd: 620_000 },
];
const SPANIEN_WIRD_TEURER_SQL = "UPDATE telnyx_preis SET mikro_usd = 620000 WHERE zielvorwahl = '34612'";
const ALLE_LEITUNGEN_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || i, 'elevenlabs', 't_voll_' || i, now() + interval '1 hour' FROM generate_series(1, 100) AS i`;
const LEITUNGEN_FREIGEBEN_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'voll_%'";
const SCHON_GEBUCHT_SQL = `INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at)
  VALUES ('ue_vorab_' || $1::text, $1, $2, $3, 0, '2026-06-01T00:00:00.000Z')`;

const SATZ_FAKTOR_3_BIS_10_MINUTEN = "Each minute of this call uses 3 minutes of the user's plan, so it can last up to 10 minutes. Tell the user.";
const SATZ_FAKTOR_5_BIS_1_MINUTE = "Each minute of this call uses 5 minutes of the user's plan, so it can last up to 1 minute. Tell the user.";

const PAKET_AUFGEBRAUCHT =
  "The call minutes included in your plan are used up. No call was placed. You can add call minutes in the Hermes dashboard under “Add minutes”.";

const kundenMitUsNummer = vorspannMandanten({
  kennung: "minutenverbrauch",
  anzahl: 9,
  angaben: { ownerName: "Kunde Minutenverbrauch", stripePlanSlug: "starter" },
});
const BETREIBER = { id: BOOTSTRAP_TENANT_ID };
const subjectVon = ({ id }) => `sub-${id}`;
let idp;
let srv;

before(async () => {
  idp = await startIdp();
  const { tenants, numbers, profiles } = kundenMitUsNummer.saat;
  srv = await starteHermesAufTestdatenbank({
    env: {
      ...kundenMitUsNummer.env,
      ...vorspannMandantenUmgebung([BETREIBER.id, ...tenants.map(({ id }) => id)]),
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      OWNER_IDP_SUBJECT: subjectVon(BETREIBER),
      MULTI_TENANT: "true",
      MINUTEN_STARTER: "30",
    },
    seed: seedState({ numbers, profiles, tenants: tenants.map((mandant) => ({ ...mandant, idpSubject: subjectVon(mandant) })) }),
    vorStart: preislisteSaat(PREISE_MIKRO_USD),
  });
  await uhrAnhalten(srv);
}, GRENZE);

after(async () => {
  await srv?.stop();
  await idp?.close();
}, GRENZE);

async function kundeMitRestminuten(restminuten) {
  const kunde = kundenMitUsNummer.naechster();
  await srv.sql(SCHON_GEBUCHT_SQL, [kunde.id, USAGE_EVENT_KIND.VOICE_MINUTE, 30 - restminuten]);
  return kunde;
}

async function sendePlaceCall(kunde, ziel) {
  const auftrag = { to: ziel, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", language: "de" };
  const token = await idp.sign({ sub: subjectVon(kunde) });
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", auftrag)));
}

async function placeCall(kunde, ziel) {
  const ergebnis = await sendePlaceCall(kunde, ziel);
  assert.notEqual(ergebnis.isError, true, `Vorbedingung: place_call gibt einen Anruf zurück: ${JSON.stringify(ergebnis)}`);
  return ergebnis;
}

const auskunftAus = ({ plan_minutes_per_call_minute: faktor, max_call_minutes: hoechstminuten }) => ({ faktor, hoechstminuten });

function minutenAuskunft({ content: [{ text }], structuredContent }) {
  const endeStartzeile = text.indexOf("}") + 1;
  return {
    felder: auskunftAus(structuredContent),
    startzeile: auskunftAus(JSON.parse(text.slice(0, endeStartzeile))),
    saetze: text.slice(endeStartzeile).split("\n").filter((zeile) => /minute/i.test(zeile)),
  };
}

const auskunft = ({ faktor, hoechstminuten, saetze }) => ({
  felder: { faktor, hoechstminuten },
  startzeile: { faktor, hoechstminuten },
  saetze,
});

const hoechstdauerGespeichert = (t, callId) =>
  srv.warteBis(t, async () => {
    const { rows } = await srv.sql("SELECT max_duration_s FROM call WHERE id = $1", [callId]);
    return rows[0].max_duration_s;
  });

const STARTS = [
  {
    name: "30 Restminuten zu einem italienischen Handy: 3 Paketminuten je Gesprächsminute, höchstens 10 Minuten, dazu der Satz für den Kunden",
    restminuten: 30,
    ziel: ITALIENISCHES_HANDY_FAKTOR_3,
    erwartet: { faktor: 3, hoechstminuten: 10, saetze: [SATZ_FAKTOR_3_BIS_10_MINUTEN] },
  },
  {
    name: "30 Restminuten zu einem deutschen Handy: 1 Paketminute je Gesprächsminute, höchstens 30 Minuten, kein zusätzlicher Satz",
    restminuten: 30,
    ziel: DEUTSCHES_HANDY_FAKTOR_1,
    erwartet: { faktor: 1, hoechstminuten: 30, saetze: [] },
  },
  {
    name: "5 Restminuten zu einem Ziel mit Faktor 5: höchstens 1 Minute, der Satz steht in der Einzahl",
    restminuten: 5,
    ziel: FRANZOESISCHES_HANDY_FAKTOR_5,
    erwartet: { faktor: 5, hoechstminuten: 1, saetze: [SATZ_FAKTOR_5_BIS_1_MINUTE] },
  },
];

for (const { name, restminuten, ziel, erwartet } of STARTS)
  test(`Der Assistent erfährt beim Start, wie schnell der Anruf Minuten verbraucht: ${name}`, GRENZE, async () => {
    const kunde = await kundeMitRestminuten(restminuten);

    const antwort = await placeCall(kunde, ziel);

    assert.deepEqual(minutenAuskunft(antwort), auskunft(erwartet));
  });

test("Der Betreiber hat keine Minutengrenze: sein Anruf nennt Faktor 1 und höchstens 120 Minuten, ohne Satz", GRENZE, async () => {
  const antwort = await placeCall(BETREIBER, ITALIENISCHES_HANDY_FAKTOR_3);

  assert.deepEqual(minutenAuskunft(antwort), auskunft({ faktor: 1, hoechstminuten: 120, saetze: [] }));
});

test("Wird das Ziel teurer, während es klingelt, nennt eine doppelte Anfrage weiter die Werte des laufenden Anrufs: 3 und 10, nicht 5 und 6", GRENZE, async () => {
  const kunde = await kundeMitRestminuten(30);
  const erste = await placeCall(kunde, SPANISCHES_HANDY_FAKTOR_3);
  await srv.sql(SPANIEN_WIRD_TEURER_SQL);

  const zweite = await placeCall(kunde, SPANISCHES_HANDY_FAKTOR_3);

  assert.equal(zweite.structuredContent.call_id, erste.structuredContent.call_id);
  assert.deepEqual(minutenAuskunft(zweite), auskunft({ faktor: 3, hoechstminuten: 10, saetze: [SATZ_FAKTOR_3_BIS_10_MINUTEN] }));
});

test("Läuft das Gespräch seit 61 Sekunden, nennt eine doppelte Anfrage die beim Abheben gespeicherten 10 Minuten, nicht die 8 aus dem kleineren Rest", GRENZE, async (t) => {
  const kunde = await kundeMitRestminuten(30);
  const erste = await placeCall(kunde, ITALIENISCHES_HANDY_FAKTOR_3);
  const callId = erste.structuredContent.call_id;
  await gespraechVerbinden(srv, callId, t.signal);
  assert.equal(await hoechstdauerGespeichert(t, callId), 600, "Vorbedingung: beim Abheben sind 600 Sekunden gespeichert");
  await uhrVorstellen(srv, 61_000);

  const zweite = await placeCall(kunde, ITALIENISCHES_HANDY_FAKTOR_3);

  assert.equal(zweite.structuredContent.call_id, callId);
  assert.deepEqual(minutenAuskunft(zweite), auskunft({ faktor: 3, hoechstminuten: 10, saetze: [SATZ_FAKTOR_3_BIS_10_MINUTEN] }));
  await beinLegtAuf(srv, callId);
});

test("Wartet der Anruf auf eine freie Leitung, nennt die Antwort dieselben Werte wie bei einem sofort gewählten: 3 und 10", GRENZE, async (t) => {
  const kunde = await kundeMitRestminuten(30);
  await srv.sql(ALLE_LEITUNGEN_BELEGEN_SQL);
  t.after(() => srv.sql(LEITUNGEN_FREIGEBEN_SQL));

  const antwort = await placeCall(kunde, ITALIENISCHES_HANDY_FAKTOR_3);

  const gewaehlt = srv.vorspannAttrappe.waehlbefehle.filter((befehl) => befehl === `vorspann-${antwort.structuredContent.call_id}`);
  assert.deepEqual(gewaehlt, [], "Vorbedingung: der Anruf wartet und ist noch nicht gewählt");
  assert.deepEqual(minutenAuskunft(antwort), auskunft({ faktor: 3, hoechstminuten: 10, saetze: [SATZ_FAKTOR_3_BIS_10_MINUTEN] }));
});

const ABLEHNUNGEN = [
  {
    name: "4 Restminuten bei Faktor 5: die Ablehnung nennt 5 und 4",
    restminuten: 4,
    text: "Each minute to this destination uses 5 plan minutes, but only 4 are left. No call was placed. You can add call minutes in the Hermes dashboard under “Add minutes”.",
  },
  {
    name: "1 Restminute bei Faktor 5: die Ablehnung nennt 5 und 1, in der Einzahl",
    restminuten: 1,
    text: "Each minute to this destination uses 5 plan minutes, but only 1 is left. No call was placed. You can add call minutes in the Hermes dashboard under “Add minutes”.",
  },
  {
    name: "keine Restminuten bei Faktor 5: die Ablehnung sagt, dass das Paket aufgebraucht ist, und verweist auf den Tarifwechsel",
    restminuten: 0,
    text: PAKET_AUFGEBRAUCHT,
  },
];

for (const { name, restminuten, text } of ABLEHNUNGEN)
  test(`Reichen die Restminuten nicht für eine Gesprächsminute, wählt Hermes nicht und sagt dem Assistenten warum: ${name}`, GRENZE, async () => {
    const kunde = await kundeMitRestminuten(restminuten);

    const { isError, content } = await sendePlaceCall(kunde, FRANZOESISCHES_HANDY_FAKTOR_5);

    assert.deepEqual({ isError, content }, { isError: true, content: [{ type: "text", text }] });
    const { rows } = await srv.sql("SELECT id FROM call WHERE tenant_id = $1", [kunde.id]);
    assert.deepEqual(rows, [], "es ist kein Anruf entstanden");
  });

const UNVOLLSTAENDIGE_ABLEHNUNGEN = [
  { name: "der Rest fehlt", zahlen: { minutenfaktor: 5 } },
  { name: "der Faktor fehlt", zahlen: { restminuten: 4 } },
];

for (const { name, zahlen } of UNVOLLSTAENDIGE_ABLEHNUNGEN)
  test(`Kommt die Ablehnung wegen der Minuten nur mit einer der beiden Zahlen an, nennt place_call keine und sagt, dass das Paket aufgebraucht ist: ${name}`, async () => {
    const placeCallWerkzeug = captureToolHandlers(mitTexterzeugung({ scopedTenant: "t_en", language: "en", consultAllowed: true })).get("place_call");
    const abgelehnt = async () => Response.json({ error: "minutes", reason: "minutes", ...zahlen }, { status: 402 });
    const auftrag = { to: FRANZOESISCHES_HANDY_FAKTOR_5, objective: "Book a table", opening_sentence: "I am calling to book a table for two.", language: "en" };

    const { isError, content } = await withFetch(abgelehnt, () => placeCallWerkzeug(auftrag));

    assert.deepEqual({ isError, content }, { isError: true, content: [{ type: "text", text: PAKET_AUFGEBRAUCHT }] });
  });
