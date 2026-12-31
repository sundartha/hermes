import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { kundenJeFall, pruefeAbgelehnt, sendeAuftrag } from "./auftrag-am-anruf-eingang.js";
import { starteErfolgreicheAttrappe } from "./vorspann-fahrzeug.js";

const GRENZE = { timeout: 120_000 };
const MANDANTEN_ANZAHL = 4;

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

function einHermes(schalter) {
  const mandanten = kundenJeFall("kontext", MANDANTEN_ANZAHL);
  const tenantIds = mandanten.saat.tenants.map(({ id }) => id);
  const umgebung = { mandanten };
  before(async () => {
    const { env, attrappe, close } = await starteErfolgreicheAttrappe("kontext", tenantIds);
    umgebung.schliesseAnbieter = close;
    umgebung.anbieter = attrappe;
    umgebung.srv = await starteHermesAufTestdatenbank({
      env: { ...env, ...mandanten.env, ...schalter },
      seed: seedState(mandanten.saat),
    });
  }, GRENZE);
  after(async () => {
    await umgebung.srv?.stop();
    await umgebung.schliesseAnbieter?.();
  }, GRENZE);
  return umgebung;
}

function gewaehlterAnruf({ status, koerper, anrufe, waehlauftraege }) {
  assert.equal(status, 200, JSON.stringify(koerper));
  assert.equal(anrufe.length, 1, "genau ein Anruf angelegt");
  assert.equal(waehlauftraege.length, 1, "genau ein Waehlauftrag beim Anbieter");
  return anrufe[0];
}

describe("Kontext an", () => {
  const umgebung = einHermes({ ASSISTANT_CONTEXT_ENABLED: "true" });

  test("HC1 gueltiger Kontext: der Anruf wird gewaehlt und traegt den Kontext", GRENZE, async () => {
    const anruf = gewaehlterAnruf(await sendeAuftrag(umgebung, { context: CTX }));
    assert.deepEqual(anruf.context, CTX);
  });

  test("HC2 ein Fakt mit 201 Zeichen: 400 mit Feld und Grenze, kein Anruf, keine Wahl", GRENZE, async () => {
    const antwort = await sendeAuftrag(umgebung, { context: { key_facts: ["a".repeat(201)] } });
    pruefeAbgelehnt(antwort, { error: "list_entry_too_long", field: "context.key_facts", max: 200 });
  });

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

describe("Kontext aus", () => {
  const umgebung = einHermes({});

  test("HC6 der Anruf wird gewaehlt, der mitgeschickte Kontext kommt nicht an", GRENZE, async () => {
    const anruf = gewaehlterAnruf(await sendeAuftrag(umgebung, { context: CTX }));
    assert.equal(anruf.context, null);
  });

  test("HC9 (I10) mit Kontext meldet die Antwort: aus, nichts angekommen", GRENZE, async () => {
    const { status, koerper } = await sendeAuftrag(umgebung, { context: CTX });
    assert.equal(status, 200);
    assert.deepEqual(koerper.context_received, { active: false, ...OHNE_FELDER });
  });
});
