import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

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

const KUNDE = "t_restminuten_eingaenge";
const KUNDE_SUB = "sub-restminuten-eingaenge";
const KUNDEN_NUMMER = "+4915110008325";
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
const LESEN_WEG_FUNKTION = `CREATE FUNCTION gebuchte_minuten_weg() RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Datenbank weg'; END $$`;
const LESEN_WEG_REGEL = "CREATE POLICY gebuchte_minuten_weg ON usage_event AS RESTRICTIVE FOR SELECT USING (gebuchte_minuten_weg())";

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
      {
        id: KUNDE,
        status: "active",
        idpSubject: KUNDE_SUB,
        ownerName: "Kunde Restminuten",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: periodenbeginn(),
      },
    ],
    numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDEN_NUMMER })],
    profiles: { [KUNDE]: { maxCallsPerHour: null } },
  });
}

async function mitHermes(t, { gebucht = 0 }, lauf) {
  const idp = await startIdp();
  t.after(() => idp.close());
  const srv = await starteHermesAufTestdatenbank({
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
  const speichern = { angehalten: false };
  const hermes = {
    srv,
    bucht: (menge, kennung) => srv.sql(GEBUCHT_SQL, [`ue_restminuten_eingaenge_${kennung}`, KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE, menge, isoVor(GEBUCHT_VOR_SEKUNDEN)]),
    async speichernHaengt() {
      await srv.speichern.anhalten();
      speichern.angehalten = true;
    },
    async speichernFreigeben() {
      speichern.angehalten = false;
      await srv.speichern.freigeben();
    },
  };
  try {
    await srv.sql(ABO_AKTIV_SQL, [KUNDE]);
    if (gebucht) await hermes.bucht(gebucht, "vorab");
    await lauf(hermes);
  } finally {
    if (speichern.angehalten) await srv.speichern.freigeben();
    await srv.stop();
  }
}

async function ausgehend(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Identity": KUNDE_SUB },
    body: JSON.stringify(AUSGEHENDER_AUFTRAG),
  });
  return { status: antwort.status, error: (await antwort.json()).error };
}

const ABGELEHNT_MINUTES = { status: HTTP_ZAHLUNG_NOETIG, error: "minutes" };

async function gebuchteMinutenNichtLesbar(srv) {
  await srv.sql(LESEN_WEG_FUNKTION);
  await srv.sql(LESEN_WEG_REGEL);
}

test("Haengt das Speichern, lehnt das Minuten-Tor einen ausgehenden Anruf bei 30 gebuchten Minuten mit 402 minutes ab, ohne auf das Speichern zu warten", GRENZE, async (t) => {
  await mitHermes(t, { gebucht: KONTINGENT }, async (hermes) => {
    await hermes.speichernHaengt();

    assert.deepEqual(await ausgehend(hermes.srv), ABGELEHNT_MINUTES, "das Tor urteilt aus der Datenbank, solange das Speichern haengt");
  });
});

test("Bucht eine andere Instanz Minuten, laesst das Minuten-Tor bei 29 gebuchten Minuten zu und lehnt bei 30 mit 402 minutes ab", GRENZE, async (t) => {
  await mitHermes(t, {}, async (hermes) => {
    await hermes.bucht(KONTINGENT - 1, "29");
    assert.notDeepEqual(await ausgehend(hermes.srv), ABGELEHNT_MINUTES, "29 von 30 Minuten gebucht: das Tor laesst zu");

    await hermes.bucht(1, "30");

    assert.deepEqual(await ausgehend(hermes.srv), ABGELEHNT_MINUTES, "30 von 30 Minuten gebucht: das Tor lehnt ohne Neustart ab");
  });
});

test("Scheitert das Lesen der gebuchten Minuten, lehnt das Minuten-Tor einen ausgehenden Anruf mit 402 minutes ab", GRENZE, async (t) => {
  await mitHermes(t, { gebucht: 10 }, async ({ srv }) => {
    await gebuchteMinutenNichtLesbar(srv);

    assert.deepEqual(await ausgehend(srv), ABGELEHNT_MINUTES, "Lesefehler: nie grosszuegiger, das Tor lehnt ab");
  });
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
  await mitHermes(t, { gebucht: 10 }, async (hermes) => {
    const { srv } = hermes;
    const summe = await srv.anfragen.zaehlen(SUMME_DER_GEBUCHTEN_MINUTEN, KUNDE);
    await hermes.speichernHaengt();

    const antwort = postTelnyxIncoming(srv, { callSid: "CA-restminuten-eingaenge", from: ANRUFER, to: KUNDEN_NUMMER });
    const beantwortet = erledigtMelder(antwort);
    await srv.warteBis(t, async () => beantwortet.erledigt() || (await srv.anfragen.gezaehlt(summe)) > 0, [beantwortet.melder]);
    await hermes.speichernFreigeben();
    const res = await antwort;

    assert.equal(res.status, HTTP_OK);
    const texml = await res.text();
    assert.ok(!texml.includes(ABSAGE), `20 Restminuten: keine Absage, obwohl das Speichern hing, bekommen:\n${texml}`);
    assert.match(texml, /<Dial\b/, `20 Restminuten: der Anruf wird durchgestellt, bekommen:\n${texml}`);
  });
});

async function anrufLaeuft(srv, callId) {
  await srv.sql(LAUFENDER_ANRUF_SQL, [callId, KUNDE, `token-${callId}`, isoVor(LAEUFT_SEIT_SEKUNDEN), HOECHSTDAUER_S]);
}

async function anrufzeile(srv, callId) {
  const {
    rows: [zeile],
  } = await srv.sql(ANRUFZEILE_SQL, [callId]);
  return zeile;
}

const wacheHatGeprueft = (t, srv, callId) =>
  srv.warteBis(t, async () => {
    const zeile = await anrufzeile(srv, callId);
    return zeile.status !== "active" || zeile.geld_geprueft_bis ? zeile : null;
  });

const wacheMeldetErschoepft = (callId) => `Restminuten aufgebraucht (call=${callId})`;

function vonDerWacheBeendet(zeile, warum) {
  assert.notEqual(zeile.status, "active", `${warum}: die Minuten-Wache beendet den Anruf`);
  assert.equal(zeile.failure_reason, ENDGRUND_MINUTEN_ERSCHOEPFT, `${warum}: der Anruf endet mit dem Grund der Minuten-Wache`);
}

test("Haengt das Speichern, meldet die Minuten-Wache den laufenden Anruf eines Kunden mit 20 Restminuten nicht als erschoepft, der Anruf laeuft weiter", GRENZE, async (t) => {
  await mitHermes(t, { gebucht: 10 }, async (hermes) => {
    const { srv } = hermes;
    const callId = "call_restminuten_eingaenge_wache";
    const summe = await srv.anfragen.zaehlen(SUMME_DER_GEBUCHTEN_MINUTEN, KUNDE);
    await hermes.speichernHaengt();

    await anrufLaeuft(srv, callId);
    await srv.warteBis(t, async () => {
      if ((await srv.anfragen.gezaehlt(summe)) > 0) return true;
      if (srv.stdout.includes(wacheMeldetErschoepft(callId))) return true;
      return (await anrufzeile(srv, callId)).status !== "active";
    });
    await hermes.speichernFreigeben();
    const zeile = await wacheHatGeprueft(t, srv, callId);

    assert.equal(zeile.status, "active", `20 Restminuten: die Wache beendet den Anruf nicht, obwohl das Speichern hing (Grund ${zeile.failure_reason})`);
    assert.ok(zeile.geld_geprueft_bis, "die Wache traegt die naechste Pruefung ein");
  });
});

test("Bucht eine andere Instanz die restlichen Minuten, meldet die Minuten-Wache erschoepft und beendet den laufenden Anruf", GRENZE, async (t) => {
  await mitHermes(t, { gebucht: 10 }, async (hermes) => {
    const { srv } = hermes;
    const callId = "call_restminuten_eingaenge_verbraucht";
    await anrufLaeuft(srv, callId);
    assert.equal((await wacheHatGeprueft(t, srv, callId)).status, "active", "Vorbedingung: mit 20 Restminuten laeuft der Anruf weiter");

    await hermes.bucht(KONTINGENT - 10, "rest");
    const ende = await srv.warteBis(t, async () => {
      const zeile = await anrufzeile(srv, callId);
      return zeile.status === "active" ? null : zeile;
    });

    vonDerWacheBeendet(ende, "30 von 30 Minuten gebucht");
  });
});

test("Scheitert das Lesen der gebuchten Minuten, beendet die Minuten-Wache den laufenden Anruf", GRENZE, async (t) => {
  await mitHermes(t, { gebucht: 10 }, async ({ srv }) => {
    const callId = "call_restminuten_eingaenge_lesefehler";
    const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "usage_event", bei: "lesen", wenn: liestNur("usage_event") });

    await anrufLaeuft(srv, callId);

    vonDerWacheBeendet(await wacheHatGeprueft(t, srv, callId), "Lesefehler");
    await stoerung.beheben();
  });
});
