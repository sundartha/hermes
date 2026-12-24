import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { seedState, postTelnyxIncoming } from "../helpers.js";
import { starteHermesAufPgliteMitNutzungsereignissen, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { restminuten, restsekunden } from "../../src/billing/restminuten.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const GLEICHZEITIGE_SERVER = 3;
const SEKUNDEN_JE_TAG = 86_400;
const MS_JE_SEKUNDE = 1000;

const KUNDE = "tenant-minuten";
const KUNDEN_NUMMER = "+4915110000071";
const BETREIBER_NUMMER = "+4915110000072";
const ANRUFER = "+4915199999971";

const PERIODE_SEIT_TAGEN = 5;
const VORIGE_PERIODE_VOR_TAGEN = 10;
const STARTER_KONTINGENT = 30;
const PRO_KONTINGENT = 120;

const MINUTEN_UMGEBUNG = { MULTI_TENANT: "true", MINUTEN_STARTER: String(STARTER_KONTINGENT), MINUTEN_PRO: String(PRO_KONTINGENT) };

const ABSAGE = LOCALES.en.budgetExhaustedHangup;

const sekundenVor = (tage) => Math.floor(Date.parse(isoVor(tage * SEKUNDEN_JE_TAG)) / MS_JE_SEKUNDE);

function kundenAbo({ plan = "starter" } = {}) {
  return { stripePlanSlug: plan, stripeCurrentPeriodStart: sekundenVor(PERIODE_SEIT_TAGEN) };
}

const GEBUCHT_VOR_SEKUNDEN = 60;

function gebuchteMinuten(menge, { vorSekunden = GEBUCHT_VOR_SEKUNDEN, kennung = "a" } = {}) {
  return {
    id: `ue_${KUNDE}_${kennung}`,
    tenantId: KUNDE,
    callId: null,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: menge,
    costCents: 0,
    occurredAt: isoVor(vorSekunden),
    stripeMeterSent: false,
  };
}

function saat({ abo = {}, gebucht = [] } = {}) {
  const bestand = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      { id: KUNDE, status: "active", idpSubject: "sub-minuten", ownerName: "Kunde", kycLevel: "card", ...abo },
    ],
    numbers: [
      vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDEN_NUMMER }),
      vorspannSeedNummer({ tenantId: BOOTSTRAP_TENANT_ID, nummer: BETREIBER_NUMMER }),
    ],
  });
  bestand.usageEvents = gebucht;
  return bestand;
}

const KOPIE_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'inbound', 'active', $4, $4, 1800)`;

async function anrufLaeuftInAnderemProzess(srv, { kennung, seitSekunden }) {
  await srv.sql(LAUFENDER_ANRUF_SQL, [kennung, KUNDE, `token-${kennung}`, isoVor(seitSekunden)]);
}

async function eingehendAn(nummer, { env = {}, abo, zustand = "aktiv", gebucht, vorher } = {}) {
  const srv = await starteHermesAufPgliteMitNutzungsereignissen({ env: { ...MINUTEN_UMGEBUNG, ...env }, seed: saat({ abo, gebucht }) });
  try {
    await srv.sql(KOPIE_SETZEN_SQL, [KUNDE, zustand]);
    if (vorher) await vorher(srv);
    const res = await postTelnyxIncoming(srv, { callSid: `CA-minuten-${nummer.slice(-4)}`, from: ANRUFER, to: nummer });
    assert.equal(res.status, HTTP_OK);
    return await res.text();
  } finally {
    await srv.stop();
  }
}

function abgesagt(texml, warum) {
  assert.ok(texml.includes(ABSAGE), `${warum}: erwartet die Ansage budgetExhaustedHangup, bekommen:\n${texml}`);
  assert.match(texml, /<Hangup\/>/, `${warum}: erwartet <Hangup/>`);
  assert.doesNotMatch(texml, /<Dial\b/, `${warum}: es wird nicht durchgestellt`);
}

function durchgestellt(texml, warum) {
  assert.match(texml, /<Dial\b/, `${warum}: erwartet die Uebergabe per <Dial>, bekommen:\n${texml}`);
  assert.ok(!texml.includes(ABSAGE), `${warum}: keine Absage-Ansage`);
}

describe("Eingehende Anrufe eines Kunden nach Zustand und Restminuten", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("Aktiver Starter-Kunde mit 0 Restminuten: eingehender Anruf hoert die Absage und wird aufgelegt", async () => {
    const texml = await eingehendAn(KUNDEN_NUMMER, { abo: kundenAbo(), gebucht: [gebuchteMinuten(STARTER_KONTINGENT)] });
    abgesagt(texml, "30 von 30 Minuten gebucht");
  });

  test("Aktiver Starter-Kunde mit freien Minuten: eingehender Anruf wird durchgestellt", async () => {
    const texml = await eingehendAn(KUNDEN_NUMMER, { abo: kundenAbo(), gebucht: [gebuchteMinuten(STARTER_KONTINGENT - 1)] });
    durchgestellt(texml, "29 von 30 Minuten gebucht, 1 Restminute");
  });

  for (const zustand of ["zahlung_offen", "beendet", "ohne_abo"]) {
    test(`Kunde im Zustand ${zustand} mit freien Minuten: eingehender Anruf hoert die Absage und wird aufgelegt`, async () => {
      const texml = await eingehendAn(KUNDEN_NUMMER, { abo: kundenAbo(), zustand });
      abgesagt(texml, `Zustand ${zustand}`);
    });
  }

  test("Kunde ohne Zustand in der Kopie (null) mit freien Minuten: eingehender Anruf hoert die Absage", async () => {
    const texml = await eingehendAn(KUNDEN_NUMMER, { abo: kundenAbo(), zustand: null });
    abgesagt(texml, "Zustand null");
  });

  test("Aktiver Kunde ohne Periode in der Kopie hat 0 Restminuten: eingehender Anruf hoert die Absage", async () => {
    const texml = await eingehendAn(KUNDEN_NUMMER, { abo: { stripePlanSlug: "starter" } });
    abgesagt(texml, "ohne Periodenbeginn");
  });

  test("Minuten aus der vorigen Periode zaehlen nicht: aktiver Kunde mit vollem Kontingent wird durchgestellt", async () => {
    const vorigePeriode = gebuchteMinuten(STARTER_KONTINGENT, { vorSekunden: VORIGE_PERIODE_VOR_TAGEN * SEKUNDEN_JE_TAG });
    const texml = await eingehendAn(KUNDEN_NUMMER, { abo: kundenAbo(), gebucht: [vorigePeriode] });
    durchgestellt(texml, "30 Minuten in der vorigen Periode, 0 in dieser");
  });

  test("SG-32 Zwei Prozesse: Kontingent 30, gebucht 28, ein laufender Anruf seit 61 s in einem anderen Prozess (2 angefangene Minuten): der naechste eingehende Anruf wird abgelehnt", async () => {
    const texml = await eingehendAn(KUNDEN_NUMMER, {
      abo: kundenAbo(),
      gebucht: [gebuchteMinuten(28)],
      vorher: (srv) => anrufLaeuftInAnderemProzess(srv, { kennung: "call_laufend_61", seitSekunden: 61 }),
    });
    abgesagt(texml, "30 - 28 - 2 laufende Minuten = 0 Restminuten");
  });

  test("Kontingent 30, gebucht 27, ein laufender Anruf seit 61 s (2 angefangene Minuten): 1 Restminute, der naechste eingehende Anruf wird durchgestellt", async () => {
    const texml = await eingehendAn(KUNDEN_NUMMER, {
      abo: kundenAbo(),
      gebucht: [gebuchteMinuten(27)],
      vorher: (srv) => anrufLaeuftInAnderemProzess(srv, { kennung: "call_laufend_61b", seitSekunden: 61 }),
    });
    durchgestellt(texml, "30 - 27 - 2 laufende Minuten = 1 Restminute");
  });
});

describe("Eingehende Anrufe bei Lesefehler und nach dem Kontingent aus den Einstellungen", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  const NUTZUNG_LESEN_WEG_FUNKTION = `CREATE FUNCTION nutzung_lesen_weg() RETURNS boolean LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Datenbank weg'; END $$`;
  const NUTZUNG_LESEN_WEG_REGEL = "CREATE POLICY nutzung_lesen_weg ON usage_event AS RESTRICTIVE FOR SELECT USING (nutzung_lesen_weg())";

  async function gebuchteMinutenNichtLesbar(srv) {
    await srv.sql(NUTZUNG_LESEN_WEG_FUNKTION);
    await srv.sql(NUTZUNG_LESEN_WEG_REGEL);
  }

  test("Scheitert das Lesen der gebuchten Minuten in der Datenbank, hoert der eingehende Anruf die Absage und wird nie durchgestellt", async () => {
    const texml = await eingehendAn(KUNDEN_NUMMER, {
      abo: kundenAbo(),
      gebucht: [gebuchteMinuten(STARTER_KONTINGENT)],
      vorher: gebuchteMinutenNichtLesbar,
    });
    abgesagt(texml, "Lesefehler bei den gebuchten Minuten");
  });

  test("MINUTEN_STARTER bestimmt das Kontingent: bei 35 gebuchten Minuten sperrt 30 und laesst 40 durch", async () => {
    const gebucht = [gebuchteMinuten(35)];
    abgesagt(await eingehendAn(KUNDEN_NUMMER, { env: { MINUTEN_STARTER: "30" }, abo: kundenAbo(), gebucht }), "MINUTEN_STARTER=30, 35 gebucht");
    durchgestellt(await eingehendAn(KUNDEN_NUMMER, { env: { MINUTEN_STARTER: "40" }, abo: kundenAbo(), gebucht }), "MINUTEN_STARTER=40, 35 gebucht");
  });

  test("MINUTEN_PRO bestimmt das Kontingent des Tarifs business: bei 100 gebuchten Minuten sperrt 100 und laesst 120 durch", async () => {
    const gebucht = [gebuchteMinuten(100)];
    const abo = kundenAbo({ plan: "business" });
    abgesagt(await eingehendAn(KUNDEN_NUMMER, { env: { MINUTEN_PRO: "100", MINUTEN_STARTER: "500" }, abo, gebucht }), "MINUTEN_PRO=100, 100 gebucht");
    durchgestellt(await eingehendAn(KUNDEN_NUMMER, { env: { MINUTEN_PRO: "120", MINUTEN_STARTER: "0" }, abo, gebucht }), "MINUTEN_PRO=120, 100 gebucht");
  });

  test("Im Test ohne MINUTEN_STARTER gilt Kontingent 0: aktiver Kunde ohne Verbrauch hoert die Absage", async () => {
    const texml = await eingehendAn(KUNDEN_NUMMER, { env: { MINUTEN_STARTER: "" }, abo: kundenAbo() });
    abgesagt(texml, "MINUTEN_STARTER leer");
  });

  test("Der Betreiber-Mandant ist ausgenommen: ohne Kontingent, Zustand und Periode wird sein eingehender Anruf durchgestellt", async () => {
    const texml = await eingehendAn(BETREIBER_NUMMER, { env: { MINUTEN_STARTER: "", MINUTEN_PRO: "" } });
    durchgestellt(texml, "Betreiber-Nummer");
  });

  for (const name of ["MINUTEN_STARTER", "MINUTEN_PRO"]) {
    for (const wert of ["abc", "-1", "2.5"]) {
      test(`Start mit ${name}=${wert} (keine ganze Zahl >= 0) bricht auch im Test ab`, async () => {
        const { code, output } = await starteHermesAufPgliteBisAbbruch({ env: { [name]: wert } });
        assert.notEqual(code, 0, `erwartet: Start mit ${name}=${wert} endet mit Fehler, Ausgabe:\n${output}`);
        assert.match(output, new RegExp(name), `die Meldung nennt ${name}`);
      });
    }
  }
});

const JETZT_MS = Date.parse("2026-06-20T10:00:00.000Z");
const abgehobenVor = (sekunden) => ({ answeredAt: new Date(JETZT_MS - sekunden * MS_JE_SEKUNDE).toISOString() });

const RESTMINUTEN_TABELLE = [
  { fall: "nichts gebucht, nichts laufend: volles Kontingent", kontingent: 30, gebucht: 0, laufende: [], rest: 30 },
  { fall: "29 von 30 gebucht: 1 Restminute", kontingent: 30, gebucht: 29, laufende: [], rest: 1 },
  { fall: "30 von 30 gebucht: 0", kontingent: 30, gebucht: 30, laufende: [], rest: 0 },
  { fall: "35 von 30 gebucht: nie negativ", kontingent: 30, gebucht: 35, laufende: [], rest: 0 },
  { fall: "28 gebucht, ein Anruf seit 61 s (2 angefangene Minuten): 0", kontingent: 30, gebucht: 28, laufende: [abgehobenVor(61)], rest: 0 },
  { fall: "27 gebucht, ein Anruf seit 61 s: 1", kontingent: 30, gebucht: 27, laufende: [abgehobenVor(61)], rest: 1 },
  { fall: "ein Anruf seit genau 60 s zaehlt 1 Minute", kontingent: 30, gebucht: 0, laufende: [abgehobenVor(60)], rest: 29 },
  { fall: "zwei laufende Anrufe zaehlen beide", kontingent: 30, gebucht: 0, laufende: [abgehobenVor(61), abgehobenVor(1)], rest: 27 },
  { fall: "ein noch nicht abgehobener Anruf zaehlt nicht", kontingent: 30, gebucht: 0, laufende: [{ answeredAt: null }], rest: 30 },
  { fall: "Abheben als Zahl in ms", kontingent: 30, gebucht: 0, laufende: [{ answeredAt: JETZT_MS - 61 * MS_JE_SEKUNDE }], rest: 28 },
  { fall: "Kontingent fehlt: 0", kontingent: undefined, gebucht: 0, laufende: [], rest: 0 },
  { fall: "Kontingent keine ganze Zahl: 0", kontingent: 2.5, gebucht: 0, laufende: [], rest: 0 },
  { fall: "Kontingent NaN: 0", kontingent: Number.NaN, gebucht: 0, laufende: [], rest: 0 },
];

for (const { fall, kontingent, gebucht, laufende, rest } of RESTMINUTEN_TABELLE) {
  test(`restminuten: ${fall}`, () => {
    assert.equal(restminuten({ kontingent, gebuchteMinuten: gebucht, laufende, jetztMs: JETZT_MS }), rest);
  });
}

const RESTSEKUNDEN_TABELLE = [
  { fall: "30 Kontingent, 28 gebucht, ein Anruf seit 61 s: 59 s", kontingent: 30, gebucht: 28, laufende: [abgehobenVor(61)], rest: 59 },
  { fall: "30 Kontingent, 30 gebucht: 0 s", kontingent: 30, gebucht: 30, laufende: [], rest: 0 },
  { fall: "1 Minute frei, ein Anruf seit 90 s: nie negativ", kontingent: 1, gebucht: 0, laufende: [abgehobenVor(90)], rest: 0 },
  { fall: "ein noch nicht abgehobener Anruf zaehlt keine Sekunde", kontingent: 1, gebucht: 0, laufende: [{ answeredAt: null }], rest: 60 },
  { fall: "Kontingent fehlt: 0 s", kontingent: undefined, gebucht: 0, laufende: [], rest: 0 },
];

for (const { fall, kontingent, gebucht, laufende, rest } of RESTSEKUNDEN_TABELLE) {
  test(`restsekunden: ${fall}`, () => {
    assert.equal(restsekunden({ kontingent, gebuchteMinuten: gebucht, laufende, jetztMs: JETZT_MS }), rest);
  });
}

const SPERRE_UNLESBAR_SQL = "ALTER TABLE tenant RENAME COLUMN abo_zustand TO abo_zustand_unlesbar";

test("Aktiver Starter-Kunde mit freien Minuten, die Sperre des Mandanten ist nicht lesbar: eingehender Anruf hoert die Absage und wird nie durchgestellt", async () => {
  const texml = await eingehendAn(KUNDEN_NUMMER, { abo: kundenAbo(), vorher: (srv) => srv.sql(SPERRE_UNLESBAR_SQL) });
  abgesagt(texml, "Lesefehler bei der Sperre des Mandanten");
});
