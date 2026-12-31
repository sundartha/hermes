import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { liestNur, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { postTelnyxIncoming, seedState, startIdp } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const HTTP_ZAHLUNG_NOETIG = 402;
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_TAG = 86_400;

const kunde = (name, stelle) => ({ id: `t_restminuten_${name}`, sub: `sub-restminuten-${name}`, nummer: `+491511000832${stelle}` });
const KUNDE = Object.freeze({
  torHaengt: kunde("tor_haengt", 1),
  torZweiteInstanz: kunde("tor_zweite_instanz", 2),
  eingehendHaengt: kunde("eingehend_haengt", 3),
  wacheHaengt: kunde("wache_haengt", 4),
  wacheZweiteInstanz: kunde("wache_zweite_instanz", 5),
  wacheLesefehler: kunde("wache_lesefehler", 6),
});
const ANRUFER = "+4915199908325";
const ZIEL = "+4915112348325";
const KONTINGENT = 30;
const PERIODE_SEIT_TAGEN = 5;
const GEBUCHT_VOR_SEKUNDEN = 60;
const LAEUFT_SEIT_SEKUNDEN = 10;
const HOECHSTDAUER_S = 1800;
const ENDGRUND_MINUTEN_ERSCHOEPFT = "budget-exhausted";
const ABSAGE = LOCALES.en.budgetExhaustedHangup;
const SUMME_DER_GEBUCHTEN_MINUTEN = /\bFROM\s+usage_event\b/i;

const ABO_AKTIV_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";
const GEBUCHT_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, NULL, $3, $4, 0, $5, false)`;
const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'inbound', 'active', $4, $4, $5)`;
const ANRUFZEILE_SQL = `SELECT c.status, c.failure_reason,
    CASE WHEN f.faellig_um > c.answered_at::timestamptz THEN f.faellig_um END AS geld_geprueft_bis
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'geld' WHERE c.id = $1`;
const AUSGEHENDER_AUFTRAG = {
  to: ZIEL,
  objective: "Termin vereinbaren",
  opening_sentence: "Here's what I'm calling about: Termin vereinbaren.",
  language: "en",
};

const periodenbeginn = () => Math.floor(Date.parse(isoVor(PERIODE_SEIT_TAGEN * SEKUNDEN_JE_TAG)) / MS_JE_SEKUNDE);

function bestand() {
  return seedState({
    settings: { allowSummaries: false },
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      ...Object.values(KUNDE).map(({ id, sub }) => ({
        id,
        status: "active",
        idpSubject: sub,
        ownerName: "Kunde Restminuten",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: periodenbeginn(),
      })),
    ],
    numbers: Object.values(KUNDE).map(({ id, nummer }) => vorspannSeedNummer({ tenantId: id, nummer })),
    profiles: Object.fromEntries(Object.values(KUNDE).map(({ id }) => [id, { maxCallsPerHour: null }])),
  });
}

let idp;
let srv;

before(async () => {
  idp = await startIdp();
  srv = await starteHermesAufTestdatenbank({
    env: {
      MULTI_TENANT: "true",
      MINUTEN_STARTER: String(KONTINGENT),
      ALLOWED_NUMBERS: ZIEL,
      FRISTEN_TAKT_MS: "40",
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
    },
    seed: bestand(),
  });
  for (const { id } of Object.values(KUNDE)) await srv.sql(ABO_AKTIV_SQL, [id]);
});

after(async () => {
  await srv?.stop();
  await idp?.close();
});

const bucht = ({ id }, menge, kennung = "vorab") =>
  srv.sql(GEBUCHT_SQL, [`ue_${id}_${kennung}`, id, USAGE_EVENT_KIND.VOICE_MINUTE, menge, isoVor(GEBUCHT_VOR_SEKUNDEN)]);

async function waehrendDasSpeichernHaengt(arbeit) {
  await srv.speichern.anhalten();
  try {
    return await arbeit();
  } finally {
    await srv.speichern.freigeben();
  }
}

async function ausgehend({ sub }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Identity": sub },
    body: JSON.stringify(AUSGEHENDER_AUFTRAG),
  });
  return { status: antwort.status, error: (await antwort.json()).error };
}

const ABGELEHNT_MINUTES = { status: HTTP_ZAHLUNG_NOETIG, error: "minutes" };

test("Haengt das Speichern, lehnt das Minuten-Tor einen ausgehenden Anruf bei 30 gebuchten Minuten mit 402 minutes ab, ohne auf das Speichern zu warten", GRENZE, async () => {
  await bucht(KUNDE.torHaengt, KONTINGENT);

  const antwort = await waehrendDasSpeichernHaengt(() => ausgehend(KUNDE.torHaengt));

  assert.deepEqual(antwort, ABGELEHNT_MINUTES, "das Tor urteilt aus der Datenbank, solange das Speichern haengt");
});

test("Bucht eine andere Instanz Minuten, laesst das Minuten-Tor bei 29 gebuchten Minuten zu und lehnt bei 30 mit 402 minutes ab", GRENZE, async () => {
  await bucht(KUNDE.torZweiteInstanz, KONTINGENT - 1, "29");
  assert.notDeepEqual(await ausgehend(KUNDE.torZweiteInstanz), ABGELEHNT_MINUTES, "29 von 30 Minuten gebucht: das Tor laesst zu");

  await bucht(KUNDE.torZweiteInstanz, 1, "30");

  assert.deepEqual(await ausgehend(KUNDE.torZweiteInstanz), ABGELEHNT_MINUTES, "30 von 30 Minuten gebucht: das Tor lehnt ohne Neustart ab");
});

function erledigtMelder(versprechen) {
  const melder = new EventEmitter();
  const zustand = { erledigt: false };
  const fertig = () => {
    zustand.erledigt = true;
    melder.emit("aenderung");
  };
  versprechen.then(fertig, fertig);
  return { melder, erledigt: () => zustand.erledigt };
}

test("Haengt das Speichern, wird ein eingehender Anruf eines Kunden mit 20 Restminuten angenommen und nicht mit der Absage aufgelegt", GRENZE, async (t) => {
  const { id, nummer } = KUNDE.eingehendHaengt;
  await bucht(KUNDE.eingehendHaengt, 10);
  const summe = await srv.anfragen.zaehlen(SUMME_DER_GEBUCHTEN_MINUTEN, id);

  const { antwort } = await waehrendDasSpeichernHaengt(async () => {
    const unterwegs = postTelnyxIncoming(srv, { callSid: "CA-restminuten-eingaenge", from: ANRUFER, to: nummer });
    const beantwortet = erledigtMelder(unterwegs);
    await srv.warteBis(t, async () => beantwortet.erledigt() || (await srv.anfragen.gezaehlt(summe)) > 0, [beantwortet.melder]);
    return { antwort: unterwegs };
  });
  const res = await antwort;

  assert.equal(res.status, HTTP_OK);
  const texml = await res.text();
  assert.ok(!texml.includes(ABSAGE), `20 Restminuten: keine Absage, obwohl das Speichern hing, bekommen:\n${texml}`);
  assert.match(texml, /<Dial\b/, `20 Restminuten: der Anruf wird durchgestellt, bekommen:\n${texml}`);
});

const anrufLaeuft = ({ id }, callId) => srv.sql(LAUFENDER_ANRUF_SQL, [callId, id, `token-${callId}`, isoVor(LAEUFT_SEIT_SEKUNDEN), HOECHSTDAUER_S]);

async function anrufzeile(callId) {
  const {
    rows: [zeile],
  } = await srv.sql(ANRUFZEILE_SQL, [callId]);
  return zeile;
}

const wacheHatGeprueft = (t, callId) =>
  srv.warteBis(t, async () => {
    const zeile = await anrufzeile(callId);
    return zeile.status !== "active" || zeile.geld_geprueft_bis ? zeile : null;
  });

function vonDerWacheBeendet(zeile, warum) {
  assert.notEqual(zeile.status, "active", `${warum}: die Minuten-Wache beendet den Anruf`);
  assert.equal(zeile.failure_reason, ENDGRUND_MINUTEN_ERSCHOEPFT, `${warum}: der Anruf endet mit dem Grund der Minuten-Wache`);
}

test("Haengt das Speichern, haelt die Minuten-Wache den laufenden Anruf eines Kunden mit 20 Restminuten nicht fuer erschoepft, der Anruf laeuft weiter", GRENZE, async (t) => {
  const callId = "call_restminuten_eingaenge_wache";
  await bucht(KUNDE.wacheHaengt, 10);
  const summe = await srv.anfragen.zaehlen(SUMME_DER_GEBUCHTEN_MINUTEN, KUNDE.wacheHaengt.id);

  await waehrendDasSpeichernHaengt(async () => {
    await anrufLaeuft(KUNDE.wacheHaengt, callId);
    await srv.warteBis(t, async () => (await srv.anfragen.gezaehlt(summe)) > 0 || (await anrufzeile(callId)).status !== "active");
  });
  const zeile = await wacheHatGeprueft(t, callId);

  assert.equal(zeile.status, "active", `20 Restminuten: die Wache beendet den Anruf nicht, obwohl das Speichern hing (Grund ${zeile.failure_reason})`);
  assert.ok(zeile.geld_geprueft_bis, "die Wache traegt die naechste Pruefung ein");
});

test("Bucht eine andere Instanz die restlichen Minuten, beendet die Minuten-Wache den laufenden Anruf", GRENZE, async (t) => {
  const callId = "call_restminuten_eingaenge_verbraucht";
  await bucht(KUNDE.wacheZweiteInstanz, 10);
  await anrufLaeuft(KUNDE.wacheZweiteInstanz, callId);
  assert.equal((await wacheHatGeprueft(t, callId)).status, "active", "Vorbedingung: mit 20 Restminuten laeuft der Anruf weiter");

  await bucht(KUNDE.wacheZweiteInstanz, KONTINGENT - 10, "rest");
  const ende = await srv.warteBis(t, async () => {
    const zeile = await anrufzeile(callId);
    return zeile.status === "active" ? null : zeile;
  });

  vonDerWacheBeendet(ende, "30 von 30 Minuten gebucht");
});

test("Scheitert das Lesen der gebuchten Minuten, beendet die Minuten-Wache den laufenden Anruf", GRENZE, async (t) => {
  const callId = "call_restminuten_eingaenge_lesefehler";
  await bucht(KUNDE.wacheLesefehler, 10);
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "usage_event", bei: "lesen", wenn: `gelesen.tenant_id = '${KUNDE.wacheLesefehler.id}' AND ${liestNur("usage_event")}` });

  await anrufLaeuft(KUNDE.wacheLesefehler, callId);

  vonDerWacheBeendet(await wacheHatGeprueft(t, callId), "Lesefehler");
  await stoerung.beheben();
});
