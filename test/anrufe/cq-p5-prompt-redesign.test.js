import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TRANSLITERATION_STEMS } from "../umlaut-stems-helper.js";

const OWNER = "Jonas Beispiel";
const DIRECTIONS = ["inbound", "outbound"];
const REAL_UMLAUT = /[äöüÄÖÜ]/u;
const FR_TRANSLITERATION_STEMS = /\betre\b|\bmeme\b|\bresponsable\b|\bnumero\b/i;
const REAL_ACCENT = /[éèêëàâäùûüôöîïç]/iu;

let systemPrompt, toolDefs;
before(async () => {
  const { speicher, db } = await oeffneFassadeAufPglite();
  await saeeBestand(
    db,
    seedState({
      calls: [],
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }],
    }),
  );
  await speicher.zustandNachladen();
  ({ systemPrompt, toolDefs } = await import("../../src/claude.js"));
});

const promptFor = (language, direction) =>
  systemPrompt(seedCall({ tenantId: BOOTSTRAP_TENANT_ID, language, direction }));

test("P5-O1 systemPrompt(de) traegt in keiner Richtung eine Umlaut-Transliteration", async () => {
  for (const direction of DIRECTIONS) {
    const prompt = await promptFor("de", direction);
    const hit = prompt.match(TRANSLITERATION_STEMS);
    assert.equal(hit, null, `de/${direction}: Transliteration "${hit?.[0]}" gefunden`);
  }
});

test("P5-O2 Gegenprobe - jeder DE-Prompt traegt echte Umlaut-Zeichen", async () => {
  for (const direction of DIRECTIONS) {
    const prompt = await promptFor("de", direction);
    assert.match(prompt, REAL_UMLAUT, `de/${direction}: kein echter Umlaut gefunden`);
  }
});

test("P5-O1b systemPrompt(fr) traegt in keiner Richtung eine Akzent-Transliteration", async () => {
  for (const direction of DIRECTIONS) {
    const prompt = await promptFor("fr", direction);
    const hit = prompt.match(FR_TRANSLITERATION_STEMS);
    assert.equal(hit, null, `fr/${direction}: Transliteration "${hit?.[0]}" gefunden`);
  }
});
test("P5-O2b Gegenprobe - jeder FR-Prompt traegt echte Akzent-Zeichen", async () => {
  for (const direction of DIRECTIONS) {
    const prompt = await promptFor("fr", direction);
    assert.match(prompt, REAL_ACCENT, `fr/${direction}: kein echter Akzent gefunden`);
  }
});

test("P5-O3 end_call- und take_message-Description (de) sind frei von Transliteration", () => {
  for (const tool of toolDefs("de")) {
    const hit = tool.description.match(TRANSLITERATION_STEMS);
    assert.equal(hit, null, `${tool.name}: Transliteration "${hit?.[0]}" in Description`);
    assert.match(tool.description, REAL_UMLAUT, `${tool.name}: kein echter Umlaut in Description`);
  }
});

test("P5-O4 SITUATION steht vor SO SPRICHST DU und vor DEINE GRENZEN", async () => {
  for (const direction of DIRECTIONS) {
    const prompt = await promptFor("de", direction);
    const iSituation = prompt.indexOf("SITUATION:");
    const iSpeech = prompt.indexOf("SO SPRICHST DU:");
    const iBoundaries = prompt.indexOf("DEINE GRENZEN:");
    assert.ok(iSituation !== -1, `${direction}: SITUATION fehlt`);
    assert.ok(iSpeech !== -1, `${direction}: SO SPRICHST DU fehlt`);
    assert.ok(iBoundaries !== -1, `${direction}: DEINE GRENZEN fehlt`);
    assert.ok(iSituation < iSpeech, `${direction}: SITUATION muss vor SO SPRICHST DU stehen`);
    assert.ok(iSpeech < iBoundaries, `${direction}: SO SPRICHST DU muss vor DEINE GRENZEN stehen`);
  }
});

test("P5-O5 inbound traegt keinen DEIN AUFTRAG-Block, outbound schon", async () => {
  const inbound = await promptFor("de", "inbound");
  const outbound = await promptFor("de", "outbound");
  assert.ok(!inbound.includes("DEIN AUFTRAG:"), "inbound darf keinen DEIN AUFTRAG-Block tragen");
  assert.ok(outbound.includes("DEIN AUFTRAG:"), "outbound muss einen DEIN AUFTRAG-Block tragen");
});

const NEW_TELEPHONY_MARKERS = [
  "Gerne, ich warte.",
  "Meldet sich eine andere Person",
  "Weiche dieser Frage nie aus",
  "Ziffer für Ziffer",
  "Handle sparsam",
  "Du kannst nichts nachschlagen",
];
test("P5-O6 die vier neuen Telefonie-Punkte stehen im Prompt", async () => {
  for (const direction of DIRECTIONS) {
    const prompt = await promptFor("de", direction);
    for (const marker of NEW_TELEPHONY_MARKERS) {
      assert.ok(prompt.includes(marker), `${direction}: Marker fehlt: "${marker}"`);
    }
  }
});

test('P5-O7 die Beispiel-Floskel "Alles klar," steht nicht mehr im Prompt', async () => {
  for (const direction of DIRECTIONS) {
    const prompt = await promptFor("de", direction);
    assert.ok(!prompt.includes("Alles klar,"), `${direction}: alte Floskel "Alles klar," noch im Prompt`);
  }
});
