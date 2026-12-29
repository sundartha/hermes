import assert from "node:assert/strict";
import { test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { seedCall } from "../helpers.js";
import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_PAYMENT_REQUIRED,
  HTTP_TOO_MANY,
  MIN_S,
  ZIEL,
  anrufeVon,
  aufbau,
  mitServer,
  rufe,
} from "../helpers/ausgehende-sperren.js";

const SONDERNUMMER = "+4918012345678";
const KEINE_E164_NUMMER = "+431234";
const ZIEL_AUSSERHALB_DER_LAENDER = "+33612345678";
const ABSENDER_AUS_FREMDEM_LAND = "+436601234567";
const OBJECTIVE_HOECHSTLAENGE = 500;
const SICHTBARE_ENDZIFFERN = 4;

const mitMandant = (name) => ` tenant=t-${name} requestedBy=sub-${name}`;
const nurAnrufer = (name) => ` requestedBy=sub-${name}`;
const nurMandant = (name) => ` tenant=t-${name}`;

const gesperrt = (status, grund, zusatz) => ({ status, body: { error: grund, reason: grund }, zusatz });
const eingabefehler = (body) => ({ status: HTTP_BAD_REQUEST, body });

const ALLES_VERLETZT = {
  tenant: { kycLevel: "otp", ownerName: "", status: "suspended", country: "DE" },
  nr: null,
  maxCallsPerHour: 0,
  koerper: {
    to: SONDERNUMMER,
    objective: "x".repeat(OBJECTIVE_HOECHSTLAENGE + 1),
    mandate: "kein-objekt",
    context: "kein-objekt",
  },
};

const STUFEN = [
  { name: "unbekannt", ohneSaat: true, erwartet: gesperrt(HTTP_FORBIDDEN, "tenant_unbekannt", nurAnrufer) },
  { name: "kyc", erwartet: gesperrt(HTTP_FORBIDDEN, "kyc", mitMandant) },
  { name: "name", behebt: { tenant: { kycLevel: "card" } }, erwartet: gesperrt(HTTP_FORBIDDEN, "keine_identitaet", mitMandant) },
  {
    name: "sperrliste",
    behebt: { tenant: { ownerName: "Alice Beispiel" } },
    erwartet: gesperrt(HTTP_FORBIDDEN, "denylist", (name) => ` art=SHARED_COST${nurAnrufer(name)}`),
  },
  {
    name: "format",
    behebt: { koerper: { to: KEINE_E164_NUMMER } },
    erwartet: { status: HTTP_BAD_REQUEST, body: { error: "invalid_e164", reason: "format" }, zusatz: nurAnrufer },
  },
  { name: "land", behebt: { koerper: { to: ZIEL_AUSSERHALB_DER_LAENDER } }, erwartet: gesperrt(HTTP_FORBIDDEN, "land", nurAnrufer) },
  { name: "stunde", behebt: { koerper: { to: ZIEL } }, erwartet: gesperrt(HTTP_TOO_MANY, "stundenlimit", nurAnrufer) },
  { name: "ziel", behebt: { maxCallsPerHour: null }, erwartet: gesperrt(HTTP_TOO_MANY, "ziel_limit", nurAnrufer) },
  { name: "abo", behebt: { ohneFrueherenAnruf: true }, erwartet: gesperrt(HTTP_FORBIDDEN, "abo", nurAnrufer) },
  {
    name: "text",
    behebt: { tenant: { status: "active" } },
    erwartet: eingabefehler({ error: "too_long", field: "objective", max: OBJECTIVE_HOECHSTLAENGE }),
  },
  { name: "mandat", behebt: { koerper: { objective: "Termin" } }, erwartet: eingabefehler({ error: "not_an_object", field: "mandate" }) },
  { name: "kontext", behebt: { koerper: { mandate: undefined } }, erwartet: eingabefehler({ error: "not_an_object", field: "context" }) },
  { name: "nummer", behebt: { koerper: { context: undefined } }, erwartet: gesperrt(HTTP_FORBIDDEN, "keine_tenant_nummer", mitMandant) },
  { name: "herkunft", behebt: { nr: ABSENDER_AUS_FREMDEM_LAND }, erwartet: gesperrt(HTTP_FORBIDDEN, "herkunft", mitMandant) },
  { name: "minuten", behebt: { nr: "+4930111222333" }, erwartet: gesperrt(HTTP_PAYMENT_REQUIRED, "minutes", nurMandant) },
];

function kundenJeStufe() {
  let stand = ALLES_VERLETZT;
  return STUFEN.map(({ behebt = {}, ...stufe }) => {
    stand = {
      ...stand,
      ...behebt,
      tenant: { ...stand.tenant, ...behebt.tenant },
      koerper: { ...stand.koerper, ...behebt.koerper },
    };
    return { ...stufe, ...stand };
  });
}

function saat(kunden) {
  const gespeichert = kunden.filter((kunde) => !kunde.ohneSaat);
  return aufbau(
    gespeichert.map(({ name, nr, tenant }) => ({ name, nr, tenant })),
    {
      profile: Object.fromEntries(gespeichert.map(({ name, maxCallsPerHour }) => [name, { maxCallsPerHour }])),
      calls: gespeichert
        .filter((kunde) => !kunde.ohneFrueherenAnruf)
        .map(({ name }) => seedCall({ id: `alt_${name}`, tenantId: `t-${name}`, status: "completed", to: ZIEL, startedAt: isoVor(MIN_S) })),
    },
  );
}

const pruefspurVon = (stdout) =>
  stdout
    .split("\n")
    .filter((zeile) => zeile.includes("[audit] place_call_denied "))
    .map((zeile) => zeile.replace(/^.*place_call_denied ip=\S+ /, "").replace(/^(to=\*{3}\d{4})#\S+/, "$1"));

test("POST /api/calls: verletzt ein Anruf mehrere Sperren, entscheidet immer die erste der festen Reihenfolge, mit ihrem Status, error und Prüfspur-Eintrag", async (t) => {
  const kunden = kundenJeStufe();
  const env = { ALLOWED_COUNTRY_CODES: "+43,+49", PER_TARGET_CALL_CAP: "1", ASSISTANT_CONTEXT_ENABLED: "true" };
  await mitServer({ seed: saat(kunden), env }, async (srv) => {
    const erwarteteSpur = [];
    for (const { name, koerper, erwartet } of kunden) {
      const antwort = await rufe(srv, name, koerper);
      assert.deepEqual(antwort, { status: erwartet.status, body: erwartet.body }, `Stufe ${name}: diese Sperre kommt vor allen folgenden`);
      if (erwartet.zusatz) erwarteteSpur.push(`to=***${koerper.to.slice(-SICHTBARE_ENDZIFFERN)} grund=${erwartet.body.reason}${erwartet.zusatz(name)}`);
      const neue = (await anrufeVon(srv, name)).filter((anruf) => !anruf.id.startsWith("alt_"));
      assert.deepEqual(neue, [], `Stufe ${name}: kein Anruf entsteht`);
    }
    await srv.warteBis(t, () => pruefspurVon(srv.stdout).length >= erwarteteSpur.length);
    assert.deepEqual(pruefspurVon(srv.stdout), erwarteteSpur, "je Sperre genau ein Eintrag, falsche Texte, Mandate und Kontexte hinterlassen keinen");
  });
});
