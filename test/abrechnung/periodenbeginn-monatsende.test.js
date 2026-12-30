import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbankMitNutzungsereignissen } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const KONTINGENT = 30;
const GESPERRT = 402;
const ANBIETER_BRICHT_AB = 500;
const MS_JE_SEKUNDE = 1000;

const IM_MAERZ = "2027-03-20T10:00:00.000Z";
const IM_JUNI = "2027-06-20T10:00:00.000Z";

const sekunden = (iso) => Date.parse(iso) / MS_JE_SEKUNDE;
const endetAm = (iso) => ({ stripeCurrentPeriodEnd: sekunden(iso) });

const FAELLE = [
  {
    fall: "Ende am 31.03. ohne Beginn: Minuten vom 01.03. sperren",
    jetzt: IM_MAERZ,
    abo: endetAm("2027-03-31T00:00:00.000Z"),
    gebuchtAm: "2027-03-01T00:00:00.000Z",
    status: GESPERRT,
  },
  {
    fall: "Ende am 31.03. ohne Beginn und ohne gebuchte Minuten: durchgelassen",
    jetzt: IM_MAERZ,
    abo: endetAm("2027-03-31T00:00:00.000Z"),
    status: ANBIETER_BRICHT_AB,
  },
  {
    fall: "Gespeicherter Beginn am 10.03. gilt vor dem Ende am 31.03.: Minuten vom 05.03. sperren nicht",
    jetzt: IM_MAERZ,
    abo: { ...endetAm("2027-03-31T00:00:00.000Z"), stripeCurrentPeriodStart: sekunden("2027-03-10T00:00:00.000Z") },
    gebuchtAm: "2027-03-05T00:00:00.000Z",
    status: ANBIETER_BRICHT_AB,
  },
  { fall: "Abo ohne Beginn und ohne Ende: gesperrt", jetzt: IM_MAERZ, abo: {}, status: GESPERRT },
  {
    fall: "Ende am 15.07. ohne Beginn: Minuten vom 15.06. sperren",
    jetzt: IM_JUNI,
    abo: endetAm("2027-07-15T00:00:00.000Z"),
    gebuchtAm: "2027-06-15T00:00:00.000Z",
    status: GESPERRT,
  },
  {
    fall: "Ende am 15.07. ohne Beginn: Minuten vom 14.06. sperren nicht",
    jetzt: IM_JUNI,
    abo: endetAm("2027-07-15T00:00:00.000Z"),
    gebuchtAm: "2027-06-14T00:00:00.000Z",
    status: ANBIETER_BRICHT_AB,
  },
].map((eintrag, index) => ({ ...eintrag, kunde: `kunde-${index}`, ziel: `+4915112345${index}78`, nummer: `+4915110000${index}77` }));

function bestand() {
  const saat = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      ...FAELLE.map(({ kunde, abo }) => ({
        id: kunde,
        status: "active",
        idpSubject: `sub-${kunde}`,
        ownerName: "Mara",
        kycLevel: "card",
        stripePlanSlug: "starter",
        ...abo,
      })),
    ],
    numbers: FAELLE.map(({ kunde, nummer }) => vorspannSeedNummer({ tenantId: kunde, nummer })),
    profiles: Object.fromEntries(FAELLE.map(({ kunde }) => [kunde, { maxCallsPerHour: null }])),
  });
  saat.usageEvents = FAELLE.filter(({ gebuchtAm }) => gebuchtAm).map(({ kunde, gebuchtAm }) => ({
    id: `ue_${kunde}`,
    tenantId: kunde,
    callId: null,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: KONTINGENT,
    costCents: 0,
    occurredAt: gebuchtAm,
    stripeMeterSent: false,
  }));
  return saat;
}

let attrappe;
let srv;

before(async () => {
  const kunden = FAELLE.map(({ kunde }) => kunde);
  attrappe = await starteAbbrechendeAttrappe("monatsende", [BOOTSTRAP_TENANT_ID, ...kunden]);
  srv = await starteHermesAufTestdatenbankMitNutzungsereignissen({
    env: { ...attrappe.env, MULTI_TENANT: "true", MINUTEN_STARTER: String(KONTINGENT) },
    seed: bestand(),
  });
  await srv.sql("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", [kunden]);
});

after(async () => {
  await srv?.stop();
  await attrappe?.close();
});

for (const { fall, jetzt, kunde, ziel, status } of FAELLE) {
  test(fall, async () => {
    await srv.uhr.stellen(jetzt);
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Identity": `sub-${kunde}` },
      body: JSON.stringify({ to: ziel, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
    });
    const body = await antwort.text();
    assert.equal(antwort.status, status, `${GESPERRT} heisst gesperrt, ${ANBIETER_BRICHT_AB} heisst bis zum abbrechenden Anbieter durchgelassen, bekommen ${antwort.status} ${body}`);
    if (status === GESPERRT) assert.equal(JSON.parse(body).error, "minutes", "die Antwort nennt die Minuten als Grund");
    const { rows } = await srv.sql("SELECT id FROM call WHERE tenant_id = $1 AND direction = 'outbound'", [kunde]);
    assert.equal(rows.length, status === GESPERRT ? 0 : 1, "nur ein durchgelassener Anruf wird angelegt");
  });
}
