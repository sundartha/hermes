import assert from "node:assert/strict";
import { test } from "node:test";

import { seedWithTelnyxNumber, postTelnyxIncoming } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { LOCALES } from "../../src/i18n/locales.ts";

const HTTP_OK = 200;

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

test("Kostendecke erreicht: eingehender Telnyx-Anruf hoert eine neutrale englische Ansage ohne Demo, Budget oder Betrag und wird aufgelegt", async () => {
  const srv = await starteHermesAufPglite({ env: { MAX_BUDGET_EUR: "0" }, seed: seedWithTelnyxNumber() });
  try {
    const res = await postTelnyxIncoming(srv, { callSid: "CA7368neutral" });
    assert.equal(res.status, HTTP_OK);
    const texml = await res.text();
    assert.match(texml, /<Say\b[^>]*>[\s\S]*<\/Say>\s*<Hangup\/>/, texml);
    assert.ok(texml.includes(LOCALES.en.budgetExhaustedHangup), `eingehender Anruf hoert die englische Ansage bei erreichter Kostendecke: ${texml}`);
    const gesprochen = gesprocheneTexte(texml).join(" ");
    assert.ok(gesprochen.length > 0, texml);
    assert.deepEqual(
      verrateneAngaben(gesprochen, ALLE_VERBOTENEN_WOERTER),
      [],
      `die Ansage bei erreichter Kostendecke ist neutral und nennt weder Demo noch Budget, Kosten, Guthaben oder Betrag: ${gesprochen}`,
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
