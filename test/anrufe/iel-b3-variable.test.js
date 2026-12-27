import assert from "node:assert/strict";
import test from "node:test";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { consultAllowedForCall } from "../../src/consult/gate.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { pinCall, pinCallMitZeile, pinStore, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";
import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const VARIABLE = "inbound_situation";
const LETZTER_SCHLUESSEL = "tenant_token";
const BESTANDS_SCHLUESSEL = Object.freeze([
  "eroeffnung_gesagt",
  "consult_available",
  "lookup_available",
  "opening_line",
  "eroeffnung",
  "owner_name",
  "callee",
  "objective",
  "constraints",
  "background",
  "mandate",
  "owner_timezone",
  "callee_timezone",
  "today",
  "callee_relation",
  "voicemail_line",
  "call_limit_s",
  "tenant_token",
  "situation",
  "task",
  "may_agree",
  "open_points",
]);
const AUFGEHOBENE_UEBERSCHRIFT = "SITUATION AND TASK";
const TEST_OWNER = "Quinn Beispielowner";
const ZIFFER = /\d/;
const OWNER_ZIEL = Object.freeze({ calleeIsOwner: true });
const EN_PROMPT = LOCALES.en.prompt;

const ueberschriftVon = (zeile) => {
  const ohneZeichen = zeile.replace(/^#+\s*/, "").replace(/:$/, "");
  return ohneZeichen.trim().toUpperCase();
};

function vorlagenPrompt(datei) {
  return agentKonfig(datei).agent.prompt.prompt;
}

const gesendet = (call = pinCallMitZeile()) =>
  sendeAnrufstart({ makeElevenLabsOutbound, consultAllowedForCall, store: pinStore(), call });
const blockText = () => EN_PROMPT.inboundSituation({ owner: TEST_OWNER });
const OWNER_FREMD_EROEFFNUNG = LOCALES.de.inboundEroeffnung(TEST_OWNER);
const blockTextOwner = () =>
  EN_PROMPT.inboundSituationOwner({ owner: TEST_OWNER, fremdEroeffnung: OWNER_FREMD_EROEFFNUNG });

test("IEL-B3-1: Outbound-Koerper = Bestand + genau inbound_situation, direkt vor tenant_token", async () => {
  const schluessel = Object.keys(await gesendet());

  assert.deepEqual(
    schluessel.filter((name) => name !== VARIABLE).sort(),
    [...BESTANDS_SCHLUESSEL].sort(),
  );
  assert.equal(schluessel.indexOf(VARIABLE), schluessel.indexOf(LETZTER_SCHLUESSEL) - 1);
});

test("IEL-B3-2: Fremd-Ziel - inbound_situation ist der leere String", async () => {
  const variablen = await gesendet();

  assert.equal(variablen[VARIABLE], "");
});

test("IEL-B3-3: Owner-Ziel - inbound_situation ist ebenfalls leer", async () => {
  const variablen = await gesendet({ ...pinCallMitZeile(), ...OWNER_ZIEL });

  assert.equal(variablen[VARIABLE], "");
});

test("IEL-B3-6: Blocktext nennt den Auftraggeber", () => {
  assert.ok(blockText().includes(TEST_OWNER));
  assert.ok(blockTextOwner().includes(TEST_OWNER));
});

test("IEL-B3-7: Blocktext traegt keinen Platzhalter", () => {
  assert.ok(!blockText().includes("{{"));
  assert.ok(!blockTextOwner().includes("{{"));
});

test("IEL-B3-8: Blocktext traegt keine Nummer (Positiv-Kontrolle an der Anrufernummer)", () => {
  assert.ok(ZIFFER.test(`Caller number: ${pinCall().from}`), "Positiv-Kontrolle: die Ziffern-Pruefung findet die Anrufernummer nicht");
  assert.ok(!ZIFFER.test(blockText()), "Inbound-Blocktext traegt eine Ziffer");
  assert.ok(!ZIFFER.test(blockTextOwner()), "Owner-Inbound-Blocktext traegt eine Ziffer");
});

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: IEL-B3-9: die Sektion, die der Inbound-Block aufhebt, gibt es in der Vorlage`, () => {
    const ueberschriften = vorlagenPrompt(datei).split("\n").map(ueberschriftVon);

    assert.ok(blockText().includes(AUFGEHOBENE_UEBERSCHRIFT));
    assert.ok(blockTextOwner().includes(AUFGEHOBENE_UEBERSCHRIFT));
    assert.ok(ueberschriften.includes(AUFGEHOBENE_UEBERSCHRIFT), `keine Ueberschrift der Vorlage heisst "${AUFGEHOBENE_UEBERSCHRIFT}"`);
  });
}
