import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { gewaehlterAnruf, kundenJeFall, pruefeAbgelehnt, sendeAuftrag } from "./auftrag-am-anruf-eingang.js";
import { starteAbbrechendeAttrappe, starteErfolgreicheAttrappe } from "./vorspann-fahrzeug.js";

const GRENZE = { timeout: 120_000 };
const MANDANTEN_ANZAHL = 10;
const SCHALTER_AN = { ASSISTANT_CONTEXT_ENABLED: "true" };
const SCHALTER_AUS = {};

const CTX = {
  summary: "Stammkunde will Freitag vormittag",
  recipient_relationship: "Stammfriseur",
  desired_outcome: "Termin Freitag vormittag",
  key_facts: ["Name Mueller", "bevorzugt vormittags"],
};

const OHNE_FELDER = {
  summary: false,
  key_facts_count: 0,
  recipient_relationship: false,
  desired_outcome: false,
};

const mandanten = kundenJeFall("kontext", MANDANTEN_ANZAHL);
const tenantIds = mandanten.saat.tenants.map(({ id }) => id);

function einHermes(starteAnbieter, schalter) {
  const umgebung = { mandanten };
  before(async () => {
    const attrappe = await starteAnbieter("kontext", tenantIds);
    umgebung.schliesseAnbieter = attrappe.close;
    umgebung.anbieter = attrappe.attrappe ?? attrappe;
    umgebung.srv = await starteHermesAufTestdatenbank({
      env: { ...attrappe.env, ...mandanten.env, ...schalter },
      seed: seedState(mandanten.saat),
    });
  }, GRENZE);
  after(async () => {
    await umgebung.srv?.stop();
    await umgebung.schliesseAnbieter?.();
  }, GRENZE);
  return umgebung;
}

describe("Kontext an, der Anbieter bricht die Wahl ab", () => {
  const umgebung = einHermes(starteAbbrechendeAttrappe, SCHALTER_AN);

  test("HC1 gueltiger Kontext: der Anruf wird gewaehlt und traegt den Kontext", GRENZE, async () => {
    const anruf = gewaehlterAnruf(await sendeAuftrag(umgebung, { context: CTX }));
    assert.deepEqual(anruf.context, CTX);
  });

  test("HC5 unbekanntes Feld im Kontext faellt weg, das bekannte bleibt", GRENZE, async () => {
    const anruf = gewaehlterAnruf(await sendeAuftrag(umgebung, { context: { summary: "ok", junk: "x".repeat(5000) } }));
    assert.deepEqual(anruf.context, { summary: "ok" });
  });

  const ABGELEHNT = [
    {
      fall: "HC2 key_facts-Eintrag ueber 200 Zeichen",
      context: { key_facts: ["a".repeat(201)] },
      fehler: { error: "list_entry_too_long", field: "context.key_facts", max: 200 },
    },
    {
      fall: "AL-P9-9 open_questions-Eintrag ueber 300 Zeichen",
      context: { open_questions: ["a".repeat(301)] },
      fehler: { error: "list_entry_too_long", field: "context.open_questions", max: 300 },
    },
    {
      fall: "HC3 summary ueber 1000 Zeichen",
      context: { summary: "a".repeat(1001) },
      fehler: { error: "too_long", field: "context.summary", max: 1000 },
    },
    { fall: "HC4 Kontext ist kein Objekt", context: "x", fehler: { error: "not_an_object", field: "context" } },
  ];
  for (const { fall, context, fehler } of ABGELEHNT) {
    test(`${fall}: 400, kein Anruf`, GRENZE, async () => {
      pruefeAbgelehnt(await sendeAuftrag(umgebung, { context }), fehler);
    });
  }
});

describe("Kontext aus, der Anbieter bricht die Wahl ab", () => {
  const umgebung = einHermes(starteAbbrechendeAttrappe, SCHALTER_AUS);

  test("HC6 der Anruf wird gewaehlt, der mitgeschickte Kontext kommt nicht an", GRENZE, async () => {
    const anruf = gewaehlterAnruf(await sendeAuftrag(umgebung, { context: CTX }));
    assert.equal(anruf.context, null);
  });
});

describe("Kontext an, der Anbieter nimmt die Wahl an", () => {
  const umgebung = einHermes(starteErfolgreicheAttrappe, SCHALTER_AN);

  test("HC7 (I10) die Antwort meldet, welche Kontextfelder angekommen sind", GRENZE, async () => {
    const { status, koerper } = await sendeAuftrag(umgebung, { context: CTX });
    assert.equal(status, 200);
    assert.deepEqual(koerper.context_received, {
      active: true,
      summary: true,
      key_facts_count: 2,
      recipient_relationship: true,
      desired_outcome: true,
    });
  });

  test("HC8 (I10) ohne Kontext meldet die Antwort: an, aber nichts angekommen", GRENZE, async () => {
    const { status, koerper } = await sendeAuftrag(umgebung);
    assert.equal(status, 200);
    assert.deepEqual(koerper.context_received, { active: true, ...OHNE_FELDER });
  });
});

describe("Kontext aus, der Anbieter nimmt die Wahl an", () => {
  const umgebung = einHermes(starteErfolgreicheAttrappe, SCHALTER_AUS);

  test("HC9 (I10) mit Kontext meldet die Antwort: aus, nichts angekommen", GRENZE, async () => {
    const { status, koerper } = await sendeAuftrag(umgebung, { context: CTX });
    assert.equal(status, 200);
    assert.deepEqual(koerper.context_received, { active: false, ...OHNE_FELDER });
  });
});
