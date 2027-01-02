import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { pinCall, pinStore, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";

process.env.CONSULT_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.EXA_API_KEY = "exa-test-key-torzustand";
const { elevenlabsOutbound } = await import("../../src/elevenlabs/registry.ts");
const { makeElevenLabsOutbound } = elevenlabsOutbound();
const { consultAllowedForCall } = await import("../../src/consult/eingang.ts");
const { elevenLabsLookupAvailableFor } = await import("../../src/elevenlabs/research/registry.ts");
const { openingLineHash } = await import("../../src/begriffe/ausgehender-anruf.ts");
const { planProfileFor } = await import("../../src/begriffe/plans.ts");

const VARIABLE = "consult_available";
const OFFEN = "available";
const ZU = "unavailable";

const torzustandBei = async (profil) => {
  const variablen = await sendeAnrufstart({
    makeElevenLabsOutbound,
    consultAllowedForCall,
    store: pinStore({ profil }),
  });
  return variablen[VARIABLE];
};

describe("Torzustand des Rueckfragekanals: der Wert folgt der Torkette", () => {
  it("Per-Tenant-Recht gesetzt und beide Schalter an -> available", async () => {
    assert.equal(await torzustandBei({ allowConsult: true }), OFFEN);
  });

  it("Per-Tenant-Recht NICHT gesetzt -> unavailable", async () => {
    assert.equal(await torzustandBei({ allowConsult: false }), ZU);
  });
});

describe("Torzustand des Rueckfragekanals ohne Profil", () => {
  it("die Variable ist IMMER gesetzt - auch im unbekannten Fall, und nie leer", async () => {
    const variablen = await sendeAnrufstart({
      makeElevenLabsOutbound,
      consultAllowedForCall,
      store: pinStore({ profil: null }),
    });
    assert.ok(
      Object.hasOwn(variablen, VARIABLE),
      `${VARIABLE} fehlt ganz - eine fehlende dynamische Variable hat am 14.08.2026 das ` +
        "Gespraech stumm abbrechen lassen (Close 1008)",
    );
    assert.equal(typeof variablen[VARIABLE], "string");
    assert.ok(variablen[VARIABLE].length > 0, "leerer Wert - der Prompt verzweigt ins Nichts");
  });
});

describe("Torzustand ohne verdrahtetes Tor: die Fabrik faellt auf 'nein'", () => {
  it("ohne consultAllowedForCall -> unavailable, obwohl das Profil das Recht traegt", async () => {
    const variablen = await sendeAnrufstart({
      makeElevenLabsOutbound,
      consultAllowedForCall: undefined,
      store: pinStore({ profil: { allowConsult: true } }),
    });
    assert.equal(variablen[VARIABLE], ZU);
  });
});

describe("Torzustand der Recherche: der Wert folgt der Torkette", () => {
  const LOOKUP_VARIABLE = "lookup_available";

  const lookupZustandBei = async ({ profil }) => {
    const variablen = await sendeAnrufstart({
      makeElevenLabsOutbound,
      consultAllowedForCall,
      lookupAvailableFor: elevenLabsLookupAvailableFor,
      store: pinStore({ profil }),
    });
    return variablen[LOOKUP_VARIABLE];
  };

  for (const tarif of ["starter", "business"]) {
    it(`Konto mit Tarif ${tarif} beginnt einen ausgehenden Anruf -> available`, async () => {
      assert.equal(await lookupZustandBei({ profil: { ...planProfileFor(tarif) } }), OFFEN);
    });
  }

  it("gespeichertes Profil traegt noch allowLookup: false -> trotzdem available", async () => {
    assert.equal(await lookupZustandBei({ profil: { ...planProfileFor("starter"), allowLookup: false } }), OFFEN);
  });

  it("Konto ohne gespeichertes Profil -> available", async () => {
    assert.equal(await lookupZustandBei({ profil: null }), OFFEN);
  });

  it("ohne verdrahtetes Tor -> unavailable", async () => {
    const variablen = await sendeAnrufstart({
      makeElevenLabsOutbound,
      consultAllowedForCall,
      lookupAvailableFor: undefined,
      store: pinStore({ profil: { ...planProfileFor("starter") } }),
    });
    assert.equal(variablen[LOOKUP_VARIABLE], ZU);
  });
});

describe("Wert von opening_line am Anrufstart", () => {
  const LINE = "Ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.";
  const LINE_NACH_GRUSS = "ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.";

  const openingLineBei = async (call) => {
    const variablen = await sendeAnrufstart({
      makeElevenLabsOutbound,
      consultAllowedForCall,
      store: pinStore({ profil: { allowConsult: true } }),
      call,
    });
    return variablen.opening_line;
  };

  it("festgelegte Zeile mit passendem Hash wird WOERTLICH gesendet (Umlaute ueberleben)", async () => {
    const call = pinCall();
    call.openingLine = LINE;
    call.openingLineSha256 = openingLineHash(LINE);
    assert.equal(await openingLineBei(call), LINE_NACH_GRUSS);
  });

  it("ROTPROBE A6: mutierte Zeile (Hash passt nicht) wird NIE gesendet - der Anrufstart bricht ab", async () => {
    const call = pinCall();
    call.openingLine = "Ich rufe an, um einen Termin zur Bremsenpruefung zu vereinbaren.";
    call.openingLineSha256 = openingLineHash(LINE);
    await assert.rejects(openingLineBei(call), "eine veraenderte Zeile startet keinen Anruf und wird durch keinen Ersatzsatz ersetzt");
  });

  it("Alt-Datensatz ohne Zeile -> der Anrufstart bricht ab, kein Rueckfall aus dem Auftrag", async () => {
    await assert.rejects(openingLineBei(pinCall()), "ohne gespeicherte Zeile startet kein Anruf und es wird kein Ersatzsatz gebildet");
  });
});
