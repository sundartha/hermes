import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_OUTBOUND_BOOT_ENV, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { neueAnrufNummer } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const GRENZE = { timeout: 120_000 };
const AUFTRAG = "Tisch reservieren";

const nachricht = (content, stop = "end_turn") => ({
  id: "msg_7b",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5",
  content,
  stop_reason: stop,
  stop_sequence: null,
  usage: { input_tokens: 11, output_tokens: 7 },
});
const text = (inhalt) => ({ status: HTTP_OK, body: nachricht([{ type: "text", text: inhalt }]) });
const hintergrund = (input) => ({
  status: HTTP_OK,
  body: nachricht([{ type: "tool_use", id: "tu_h", name: "hintergrund", input }], "tool_use"),
});
const AUSFALL = {
  status: HTTP_UNAVAILABLE,
  body: { type: "error", error: { type: "api_error", message: "voruebergehend" } },
};

const kennung = (fall) => `KENNUNG-${fall}-7B`;
const antwortFuer = new Map();
const anfragen = [];
const anfragenZu = (fall) => anfragen.filter((roh) => roh.includes(kennung(fall))).map((roh) => JSON.parse(roh));
const nachrichtenIn = (anfrage) => JSON.stringify(anfrage.messages);

const umgebung = {};
let nummer = 0;

before(async () => {
  umgebung.modell = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      anfragen.push(roh);
      const [, antwort] = [...antwortFuer].find(([fall]) => roh.includes(kennung(fall))) ?? [null, AUSFALL];
      res.writeHead(antwort.status, { "content-type": "application/json" });
      res.end(JSON.stringify(antwort.body));
    });
  });
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ANTHROPIC_BASE_URL: umgebung.modell.url,
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ...EL_OUTBOUND_BOOT_ENV,
      ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
      PRECALL_BRIEFING_ENABLED: "true",
      ASSISTANT_CONTEXT_ENABLED: "true",
      LLM_MAX_RETRIES: "2",
    },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] }),
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.modell?.close();
}, GRENZE);

const gibLeitungenFruehererAnrufeFrei = () => umgebung.srv.sql("DELETE FROM leitungsplatz");

async function starteAnruf(fall, antwort, { modellanfragen = 1, ...angaben } = {}) {
  antwortFuer.set(fall, antwort);
  await gibLeitungenFruehererAnrufeFrei();
  const antwortVonHermes = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to: neueAnrufNummer((nummer += 1)),
      objective: `${AUFTRAG} ${kennung(fall)}`,
      opening_sentence: "Es geht um Folgendes: Tisch reservieren.",
      ...angaben,
    }),
  });
  assert.equal(antwortVonHermes.status, HTTP_OK, "der Anruf geht raus");
  const { callId, context_received: angekommen } = await antwortVonHermes.json();
  assert.equal(anfragenZu(fall).length, modellanfragen, "so oft hat Hermes das Modell zu diesem Auftrag gefragt");
  const { calls } = await umgebung.srv.leseSpeicher();
  return { ...calls.find((anruf) => anruf.id === callId), angekommen };
}

test("Vor dem Anruf bekommt das Modell Auftrag, Zusatz und Grenzen, und sein Hintergrund steht am Anruf", GRENZE, async () => {
  const anruf = await starteAnruf(
    "vollstaendig",
    hintergrund({
      summary: "Tischreservierung.",
      recipient_relationship: "Stammlokal",
      desired_outcome: "Tisch am Freitagabend",
      key_facts: ["Name Mueller"],
      mandate: { decide_freely: "Uhrzeit ab 19 Uhr", fallback_order: "erst 19, dann 20 Uhr" },
    }),
    { briefing: "zu zweit am Fenster", constraints: "nicht im Raucherbereich" },
  );
  const gesendet = nachrichtenIn(anfragenZu("vollstaendig")[0]);
  for (const angabe of [AUFTRAG, "zu zweit am Fenster", "nicht im Raucherbereich"]) assert.ok(gesendet.includes(angabe), `das Modell bekommt „${angabe}“`);
  assert.equal(anruf.context.summary, "Tischreservierung.");
  assert.equal(anruf.context.recipient_relationship, "Stammlokal");
  assert.equal(anruf.context.desired_outcome, "Tisch am Freitagabend");
  assert.equal(anruf.angekommen.summary, true, "die Antwort meldet dem Kunden, dass es einen Hintergrund gibt");
  assert.deepEqual(anruf.context.key_facts, ["Name Mueller"]);
  assert.deepEqual(anruf.mandate, { decide_freely: "Uhrzeit ab 19 Uhr", fallback_order: "erst 19, dann 20 Uhr" });
});

test("Gibt der Kunde selbst einen Hintergrund mit, gilt dieser, und Hermes fragt das Modell nicht", GRENZE, async () => {
  const anruf = await starteAnruf("eigener_hintergrund", hintergrund({ summary: "Vom Modell." }), {
    context: { summary: "Vom Kunden." },
    modellanfragen: 0,
  });
  assert.deepEqual(anruf.context, { summary: "Vom Kunden." });
});

test("Gibt der Kunde einen Hintergrund mit leerer Faktenliste mit, gilt auch dieser, und Hermes fragt das Modell nicht", GRENZE, async () => {
  const anruf = await starteAnruf("leere_faktenliste", hintergrund({ summary: "Vom Modell." }), {
    context: { key_facts: [] },
    modellanfragen: 0,
  });
  assert.deepEqual(anruf.context, { key_facts: [] });
  assert.equal(anruf.angekommen.key_facts_count, 0);
});

test("Gibt der Kunde selbst einen Spielraum mit, gilt dieser statt dem des Modells; der Hintergrund kommt weiter vom Modell", GRENZE, async () => {
  const spielraum = { decide_freely: "Termin an einem Werktag, bis 40 Euro", fallback_order: "zuerst Mittwoch, sonst Donnerstag" };
  const anruf = await starteAnruf(
    "eigener_spielraum",
    hintergrund({ summary: "Vom Modell.", mandate: { decide_freely: "Vom Modell erfunden", fallback_order: "Vom Modell erfunden" } }),
    { mandate: spielraum },
  );
  assert.deepEqual(anruf.mandate, spielraum);
  assert.deepEqual(anruf.context, { summary: "Vom Modell." });
});

test("Lehnt das Modell mit 402 ab, weil das Guthaben leer ist, geht der Anruf raus, und der nächste Anruf fragt das Modell wieder", GRENZE, async () => {
  const guthabenLeer = { status: 402, body: { type: "error", error: { type: "billing_error", message: "credit balance is too low" } } };
  const erster = await starteAnruf("guthaben_leer", guthabenLeer);
  const zweiter = await starteAnruf("guthaben_leer", guthabenLeer, { modellanfragen: 2 });
  assert.notEqual(zweiter.id, erster.id, "der zweite Auftrag ist ein eigener Anruf");
});

for (const wert of ["accept_best", "decline", "unbekannt"]) {
  test(`Liefert das Modell das entfallene Feld on_out_of_scope (${wert}), bleibt der übrige Hintergrund erhalten und das Feld fehlt am Anruf`, GRENZE, async () => {
    const mitSpielraum = await starteAnruf(
      `mit_spielraum_${wert}`,
      hintergrund({ summary: "A.", mandate: { decide_freely: "bis 50 Euro", on_out_of_scope: wert } }),
    );
    assert.equal(mitSpielraum.context?.summary, "A.");
    assert.deepEqual(mitSpielraum.mandate, { decide_freely: "bis 50 Euro" }, "nur der Spielraum bleibt");

    const ohneSpielraum = await starteAnruf(`ohne_spielraum_${wert}`, hintergrund({ summary: "B.", mandate: { on_out_of_scope: wert } }));
    assert.equal(ohneSpielraum.context?.summary, "B.");
    assert.equal(ohneSpielraum.mandate, null, "ohne weiteres Mandatsfeld gibt es kein Mandat");
  });
}

for (const { fall, name, antwort } of [
  { fall: "nur_text", name: "liefert das Modell nur Text", antwort: text("nur Text") },
  { fall: "leeres_objekt", name: "liefert das Modell ein leeres Objekt", antwort: hintergrund({}) },
  { fall: "liste", name: "liefert das Modell eine Liste", antwort: hintergrund([1, 2]) },
  { fall: "ausfall_vor_anruf", name: "fällt das Modell mit 503 aus", antwort: AUSFALL },
]) {
  test(`Vor dem Anruf ${name}: Der Anruf geht nach genau einer Anfrage ohne Hintergrund raus`, GRENZE, async () => {
    const anruf = await starteAnruf(fall, antwort);
    assert.equal(anruf.context ?? null, null);
    assert.equal(anruf.mandate ?? null, null);
  });
}
