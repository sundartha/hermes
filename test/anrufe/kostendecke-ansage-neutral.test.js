import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState, postTelnyxIncoming } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;

const KUNDE = "tenant-ansage-neutral";
const KUNDEN_NUMMER = "+4915110007368";
const ANRUFER = "+4915199997368";
const KOPIE_AKTIV_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";

function kundeOhneRestminuten() {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      { id: KUNDE, status: "active", idpSubject: "sub-ansage-neutral", ownerName: "Kunde", kycLevel: "card", stripePlanSlug: "starter" },
    ],
    numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDEN_NUMMER })],
  });
}

const VERBOTEN_JE_SPRACHE = {
  de: ["demo", "budget", "kosten", "guthaben"],
  fr: ["démo", "démonstration", "budget", "coût", "crédit"],
  en: ["demo", "budget", "cost", "credit"],
};

const VERABSCHIEDUNG_JE_SPRACHE = {
  de: "Auf Wiederhören.",
  fr: "Au revoir.",
  en: "Goodbye.",
};

const ALLE_VERBOTENEN_WOERTER = [...new Set(Object.values(VERBOTEN_JE_SPRACHE).flat())];

function verrateneAngaben(text, verbotene) {
  const klein = text.toLowerCase();
  const treffer = verbotene.filter((wort) => klein.includes(wort));
  if (text.includes("€")) treffer.push("€");
  if ([...text].some((zeichen) => zeichen >= "0" && zeichen <= "9")) treffer.push("Ziffer");
  return treffer;
}

function gesprocheneTexte(texml) {
  return [...texml.matchAll(/<Say\b[^>]*>([\s\S]*?)<\/Say>/g)].map((treffer) => treffer[1]);
}

test("Restminuten aufgebraucht: eingehender Telnyx-Anruf eines aktiven Kunden hoert eine neutrale englische Ansage ohne Demo, Budget oder Betrag und wird aufgelegt", async () => {
  const srv = await starteHermesAufPglite({ env: { MULTI_TENANT: "true" }, seed: kundeOhneRestminuten() });
  try {
    await srv.sql(KOPIE_AKTIV_SQL, [KUNDE]);
    const res = await postTelnyxIncoming(srv, { callSid: "CA7368neutral", from: ANRUFER, to: KUNDEN_NUMMER });
    assert.equal(res.status, HTTP_OK);
    const texml = await res.text();
    assert.match(texml, /<Say\b[^>]*>[\s\S]*<\/Say>\s*<Hangup\/>/, texml);
    assert.ok(texml.includes(LOCALES.en.budgetExhaustedHangup), `eingehender Anruf hoert die englische Ansage bei aufgebrauchten Restminuten: ${texml}`);
    const gesprochen = gesprocheneTexte(texml).join(" ");
    assert.ok(gesprochen.length > 0, texml);
    assert.deepEqual(
      verrateneAngaben(gesprochen, ALLE_VERBOTENEN_WOERTER),
      [],
      `die Ansage bei aufgebrauchten Restminuten ist neutral und nennt weder Demo noch Budget, Kosten, Guthaben oder Betrag: ${gesprochen}`,
    );
  } finally {
    await srv.stop();
  }
});

for (const [sprache, verbotene] of Object.entries(VERBOTEN_JE_SPRACHE)) {
  test(`budgetExhaustedHangup (${sprache}): nicht leer, ohne Demo-, Budget- oder Kostenwort und endet mit der Verabschiedung`, () => {
    const text = LOCALES[sprache].budgetExhaustedHangup;
    assert.equal(typeof text, "string");
    assert.ok(text.trim().length > 0, `${sprache}: die Ansage ist nicht leer`);
    assert.deepEqual(
      verrateneAngaben(text, verbotene),
      [],
      `${sprache}: die Ansage bei erreichter Kostendecke nennt weder Demo noch Budget oder Kosten: ${text}`,
    );
    assert.ok(
      text.endsWith(VERABSCHIEDUNG_JE_SPRACHE[sprache]),
      `${sprache}: die Ansage endet mit „${VERABSCHIEDUNG_JE_SPRACHE[sprache]}“: ${text}`,
    );
  });
}

for (const sprache of Object.keys(VERABSCHIEDUNG_JE_SPRACHE)) {
  test(`nummerNichtErreichbar (${sprache}): nicht leer und endet mit der Verabschiedung`, () => {
    const text = LOCALES[sprache].nummerNichtErreichbar;
    assert.equal(typeof text, "string", `${sprache}: es gibt eine Ansage fuer eine unbekannte Nummer`);
    assert.ok(text.trim().length > 0, `${sprache}: die Ansage ist nicht leer`);
    assert.ok(
      text.endsWith(VERABSCHIEDUNG_JE_SPRACHE[sprache]),
      `${sprache}: die Ansage endet mit „${VERABSCHIEDUNG_JE_SPRACHE[sprache]}“: ${text}`,
    );
  });
}

test("nummerNichtErreichbar (de): bleibt wortgleich der bisherige Satz", () => {
  assert.equal(LOCALES.de.nummerNichtErreichbar, "Diese Nummer ist nicht erreichbar. Auf Wiederhören.", "der deutsche Satz bleibt wortgleich");
});

test("Die Sprachtabelle deckt alle Sprachen aus LOCALES ab", () => {
  assert.deepEqual(Object.keys(VERBOTEN_JE_SPRACHE).sort(), Object.keys(LOCALES).sort());
});
