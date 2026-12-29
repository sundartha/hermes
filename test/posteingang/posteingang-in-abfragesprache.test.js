import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ergebnisFelder, zeileZu } from "../anrufe/ergebnis-ueber-werkzeuge.js";
import {
  ERGEBNIS_DEUTSCH,
  ERGEBNIS_ENGLISCH,
  deutschGespeichert,
  eingehenderAnruf,
  ergebnisVon,
  starteHermes,
  starteUebersetzer,
  werkzeug,
} from "../anrufe/ergebnis-uebersetzer.js";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const WARTEZEIT_MS = 20_000;
const EINGETRAGEN = "2026-12-24T09:06:00.000Z";
const FORMFALSCH = [
  { language: "de_DE", id: "call_formfalsch_unterstrich" },
  { language: "x!", id: "call_formfalsch_zeichen" },
  { language: "", id: "call_formfalsch_leer" },
];
const ZU_ZWEIT = ["call_zu_zweit_1", "call_zu_zweit_2", "call_zu_zweit_3"];

const MIT_FRISTEN = eingehenderAnruf("call_fristen", {
  result: {
    reached: "person",
    counterpartyAnswer: null,
    nextSteps: [
      { who: "customer", what: "Confirm the new appointment.", until: "2026-12-28" },
      { who: "assistant", what: "Call the office back.", until: "2026-12-29T14:30" },
      { who: "customer", what: "Find the insurance card.", until: null },
    ],
  },
});

let modell;
let srv;

before(async () => {
  modell = await starteUebersetzer();
  srv = await starteHermes(modell, [
    ...["call_deutsch_gefragt", "call_ohne_sprache", "call_modell_faellt_aus", "call_modell_schweigt", "call_wird_uebersetzt", "call_ablage_unlesbar"].map((id) => eingehenderAnruf(id)),
    ...FORMFALSCH.map(({ id }) => eingehenderAnruf(id)),
    ...ZU_ZWEIT.map((id) => eingehenderAnruf(id)),
    deutschGespeichert("call_deutsch_gespeichert"),
    eingehenderAnruf("call_in_auswertung", { auswertung: "offen" }),
    MIT_FRISTEN,
  ]);
}, START);

after(async () => {
  await srv?.stop();
  await modell?.close();
});

async function kommenInDenPosteingang(...ids) {
  await srv.sql("UPDATE call SET inbox_entry_at = NULL, inbox_seen_at = NULL");
  const { rows } = await srv.sql("UPDATE call SET inbox_entry_at = $1 WHERE id = ANY($2) RETURNING id", [EINGETRAGEN, ids]);
  assert.equal(rows.length, ids.length, "Vorbedingung: die Anrufe stehen neu im Posteingang");
}

async function hatAufgaben(callId, texte) {
  for (const [nummer, text] of texte.entries()) {
    await srv.sql(
      "INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at) SELECT $1, tenant_id, id, $2, 'todo', false, $3 FROM call WHERE id = $4",
      [`ai_${callId}_${nummer}`, text, EINGETRAGEN, callId],
    );
  }
}

const posteingang = (angaben) => werkzeug(srv, "check_inbox", angaben);
const eintraegeZu = ({ structuredContent }, callId) => structuredContent.entries.filter(({ call_id: id }) => id === callId);
const ergebnisseZu = (antwort, callId) => eintraegeZu(antwort, callId).map((eintrag) => ergebnisFelder("check_inbox", eintrag));

async function giltAlsGesehen(callId) {
  const { rows: [{ gesehen }] } = await srv.sql("SELECT inbox_seen_at IS NOT NULL AS gesehen FROM call WHERE id = $1", [callId]);
  return gesehen;
}

function halteAntwortenFest(t) {
  modell.lage.gehalten = [];
  t.after(() => modell.freigeben());
}

async function bisUebersetztWird(t, abfrage) {
  await Promise.race([abfrage, srv.warteBis(t, () => modell.lage.gehalten.length > 0, [modell.ereignisse])]);
  assert.equal(modell.lage.gehalten.length, 1, "Übersetzungen, die laufen, bevor check_inbox antwortet");
}

test("Fragt der Assistent auf Deutsch nach neuen Anrufen, kommt ein englisch gespeicherter Anruf ganz auf Deutsch, genau wie von get_call_result", GRENZE, async () => {
  await kommenInDenPosteingang("call_deutsch_gefragt");
  const antwort = await posteingang({ language: "de" });
  assert.deepEqual(ergebnisseZu(antwort, "call_deutsch_gefragt"), [ERGEBNIS_DEUTSCH]);
  assert.deepEqual(await ergebnisVon(srv, "call_deutsch_gefragt"), ERGEBNIS_DEUTSCH, "get_call_result");
  const zeile = zeileZu(antwort, "call_deutsch_gefragt");
  const deutsch = [
    "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.",
    "Die Praxis hält den Platz um zehn Uhr frei.",
    "Den neuen Termin bestätigen.",
    "Eine Erinnerung per E-Mail schicken.",
  ];
  assert.deepEqual(deutsch.filter((text) => !zeile.includes(text)), [], `deutsche Texte, die in der Zeile fehlen: ${zeile}`);
});

test("Die Aufgaben eines Eintrags stehen in der Sprache seiner nächsten Schritte und behalten ihre Frist, eine Aufgabe ohne passenden Schritt bleibt unverändert", GRENZE, async () => {
  await kommenInDenPosteingang("call_fristen");
  await hatAufgaben("call_fristen", [
    "Confirm the new appointment. (2026-12-28)",
    "Call the office back. (2026-12-29 14:30)",
    "Find the insurance card.",
    "Bring the X-ray.",
  ]);
  const [eintrag] = eintraegeZu(await posteingang({ language: "de" }), "call_fristen");
  assert.deepEqual(eintrag.next_steps.map(({ what }) => what), ["Den neuen Termin bestätigen.", "«de» Call the office back.", "«de» Find the insurance card."]);
  assert.deepEqual([...eintrag.action_items].sort(), [
    "Bring the X-ray.",
    "Den neuen Termin bestätigen. (2026-12-28)",
    "«de» Call the office back. (2026-12-29 14:30)",
    "«de» Find the insurance card.",
  ]);
  assert.equal(eintrag.action_required, true);
});

test("Nennt der Assistent keine Sprache, kommt ein deutsch gespeicherter Anruf mit seinen Aufgaben auf Englisch", GRENZE, async () => {
  await kommenInDenPosteingang("call_deutsch_gespeichert");
  await hatAufgaben("call_deutsch_gespeichert", ["Den neuen Termin bestätigen. (2026-12-28)"]);
  const antwort = await posteingang({});
  assert.deepEqual(ergebnisseZu(antwort, "call_deutsch_gespeichert"), [ERGEBNIS_ENGLISCH]);
  assert.deepEqual(eintraegeZu(antwort, "call_deutsch_gespeichert")[0].action_items, ["Confirm the new appointment. (2026-12-28)"]);
});

test("Nennt der Assistent keine Sprache, kommt ein englisch gespeicherter Anruf unverändert und kostet keine Übersetzung", GRENZE, async () => {
  await kommenInDenPosteingang("call_ohne_sprache");
  const vorher = modell.ergebnisAnfragen().length;
  assert.deepEqual(ergebnisseZu(await posteingang({}), "call_ohne_sprache"), [ERGEBNIS_ENGLISCH]);
  assert.equal(modell.ergebnisAnfragen().length - vorher, 0, "Anfragen an das Modell");
});

for (const { language, id } of FORMFALSCH)
  test(`check_inbox lehnt die formfalsche Sprache ${JSON.stringify(language)} ab, und der neue Anruf kommt beim nächsten Abruf`, GRENZE, async () => {
    await kommenInDenPosteingang(id);
    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("check_inbox", { language })));
    assert.equal(antwort.isError, true, `statt einer Ablehnung kam ${JSON.stringify(antwort)}`);
    assert.deepEqual(ergebnisseZu(await posteingang({ language: "en" }), id), [ERGEBNIS_ENGLISCH]);
  });

test("Fällt das Übersetzungsmodell aus, kommt der Anruf in der gespeicherten Sprache und danach nicht noch einmal", GRENZE, async (t) => {
  await kommenInDenPosteingang("call_modell_faellt_aus");
  modell.lage.ergebnisseScheitern = true;
  t.after(() => {
    modell.lage.ergebnisseScheitern = false;
  });
  assert.deepEqual(ergebnisseZu(await posteingang({ language: "de" }), "call_modell_faellt_aus"), [ERGEBNIS_ENGLISCH]);
  assert.deepEqual(ergebnisseZu(await posteingang({ language: "de" }), "call_modell_faellt_aus"), [], "zweiter Abruf");
});

test("Sind die gespeicherten Übersetzungen nicht lesbar, kommt der Anruf in der gespeicherten Sprache und danach nicht noch einmal", GRENZE, async (t) => {
  await kommenInDenPosteingang("call_ablage_unlesbar");
  await srv.stoeren.mitFehler(/\bFROM zusammenfassung_uebersetzt\b/);
  t.after(() => srv.stoeren.aufheben());
  assert.deepEqual(ergebnisseZu(await posteingang({ language: "de" }), "call_ablage_unlesbar"), [ERGEBNIS_ENGLISCH]);
  assert.deepEqual(ergebnisseZu(await posteingang({ language: "de" }), "call_ablage_unlesbar"), [], "zweiter Abruf");
});

test("Antwortet das Übersetzungsmodell nicht innerhalb von 20 Sekunden, kommt der Anruf in der gespeicherten Sprache und danach nicht noch einmal", GRENZE, async (t) => {
  await kommenInDenPosteingang("call_modell_schweigt");
  await srv.uhr.anhalten();
  halteAntwortenFest(t);
  const abfrage = posteingang({ language: "de" });
  await bisUebersetztWird(t, abfrage);
  await srv.uhr.vorstellen(WARTEZEIT_MS);
  assert.deepEqual(ergebnisseZu(await abfrage, "call_modell_schweigt"), [ERGEBNIS_ENGLISCH]);
  modell.freigeben();
  assert.deepEqual(ergebnisseZu(await posteingang({ language: "de" }), "call_modell_schweigt"), [], "zweiter Abruf");
});

test("Solange die Übersetzung läuft, gilt ein neuer Anruf nicht als gesehen, damit er nicht verloren geht, wenn der Server jetzt ausfällt", GRENZE, async (t) => {
  await kommenInDenPosteingang("call_wird_uebersetzt");
  halteAntwortenFest(t);
  const abfrage = posteingang({ language: "de" });
  await bisUebersetztWird(t, abfrage);
  assert.equal(await giltAlsGesehen("call_wird_uebersetzt"), false, "gesehen, während die Übersetzung läuft");
  modell.freigeben();
  assert.deepEqual(ergebnisseZu(await abfrage, "call_wird_uebersetzt"), [ERGEBNIS_DEUTSCH]);
  assert.equal(await giltAlsGesehen("call_wird_uebersetzt"), true, "gesehen, nachdem der Anruf geliefert ist");
});

test("Fragen zwei Assistenten zugleich auf Deutsch, kommt jeder neue Anruf genau einmal und übersetzt", GRENZE, async (t) => {
  await kommenInDenPosteingang(...ZU_ZWEIT);
  halteAntwortenFest(t);
  const abfragen = Promise.all([posteingang({ language: "de" }), posteingang({ language: "de" })]);
  await Promise.race([abfragen, srv.warteBis(t, () => modell.lage.gehalten.length >= ZU_ZWEIT.length, [modell.ereignisse])]);
  await werkzeug(srv, "get_agent_number", { language: "en" });
  modell.freigeben();
  const antworten = await abfragen;
  for (const id of ZU_ZWEIT) assert.deepEqual(antworten.flatMap((antwort) => ergebnisseZu(antwort, id)), [ERGEBNIS_DEUTSCH], id);
});

test("Ein Anruf, der noch ausgewertet wird, kommt bei jedem Abruf ohne Ergebnis wieder und kostet keine Übersetzung", GRENZE, async () => {
  await kommenInDenPosteingang("call_in_auswertung");
  const vorher = modell.ergebnisAnfragen().length;
  for (const abruf of ["erster Abruf", "zweiter Abruf"]) {
    const offen = ergebnisseZu(await posteingang({ language: "de" }), "call_in_auswertung").map(({ result_pending, result_summary }) => ({ result_pending, result_summary }));
    assert.deepEqual(offen, [{ result_pending: true, result_summary: null }], abruf);
  }
  assert.equal(modell.ergebnisAnfragen().length - vorher, 0, "Anfragen an das Modell");
});
