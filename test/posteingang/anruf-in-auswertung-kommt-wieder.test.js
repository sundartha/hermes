import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import {
  MIT_RUECKFRAGEN, antwortVon, eingehendAusgewertet, eintragInListe, ergebnisFelder, zeileZu,
} from "../anrufe/ergebnis-ueber-werkzeuge.js";
import { FERTIG, ZUSAMMENFASSUNG } from "../anrufe/gespraech-nach-auflegen.js";
import {
  DRITTER_VERSUCH_NACH_MS, ZWEITER_VERSUCH_NACH_MS, bewertungGescheitert, eingehendAufgelegt, ergebnisDa, starteWelt, warte,
} from "../anrufe/welt-nach-auflegen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const SEITENGROESSE = 20;
const MINUTE_MS = 60_000;
const ERSTER_START_MS = Date.parse("2026-08-21T08:00:00.000Z");
const EINGETRAGEN = "2026-08-21T10:00:00.000Z";
const KEINE_SCHRITTE = /no next steps/i;
const WIRD_AUSGEWERTET = /evaluat/i;
const GESPRAECH = [
  { role: "agent", message: "Was darf ich ausrichten?" },
  { role: "user", message: "Bitte rufen Sie mich morgen zurück, Dienstag passt." },
];
const RUECKRUF = { who: "assistant", what: "Anrufer zurückrufen.", until: "2027-01-05" };

let welt;

before(async () => {
  welt = await starteWelt({ env: MIT_RUECKFRAGEN });
}, START);

after(() => welt?.stop());

const abruf = () => antwortVon(welt, "check_inbox", { language: "de" });

const eintraegeZu = ({ structuredContent }, id) => structuredContent.entries.filter((eintrag) => eintrag.call_id === id);

async function kurzfassung(id) {
  return eintraegeZu(await abruf(), id).map(({ result_pending, result_summary }) => ({ result_pending, result_summary }));
}

const IN_AUSWERTUNG = { result_pending: true, result_summary: null };

async function ersterVersuchGescheitert(t, id) {
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await eingehendAufgelegt(welt, id);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  await warte(t, welt, { worauf: `${id} steht im Posteingang`, bis: async () => {
    const { structuredContent } = await antwortVon(welt, "check_inbox", { include_seen: true, language: "de" });
    return eintraegeZu({ structuredContent }, id).length === 1;
  } });
}

test("scheitert der erste Auswertungsversuch, zeigt check_inbox den Anrufer bei jedem Abruf als „wird ausgewertet“, danach einmal mit Ergebnis und dann nicht mehr", GRENZE, async (t) => {
  const id = "call_wieder_zweiter_versuch";
  await ersterVersuchGescheitert(t, id);
  const antwort = await abruf();
  const [eintrag] = eintraegeZu(antwort, id);
  assert.deepEqual(ergebnisFelder("check_inbox", eintrag), {
    ...IN_AUSWERTUNG, reached: null, counterparty_answer: null, next_steps: [], no_next_steps: false,
  });
  assert.ok(eintrag.caller, "der Kunde erfährt schon jetzt, wer angerufen hat");
  const zeile = zeileZu(antwort, id);
  assert.match(zeile, WIRD_AUSGEWERTET);
  assert.doesNotMatch(zeile, KEINE_SCHRITTE);
  assert.deepEqual(await kurzfassung(id), [IN_AUSWERTUNG], "solange ausgewertet wird, kommt der Anruf bei jedem Abruf wieder");

  welt.modell.behebe(id);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await ergebnisDa(t, welt, id);
  assert.deepEqual(await kurzfassung(id), [{ result_pending: false, result_summary: ZUSAMMENFASSUNG }], "wer früh gefragt hat, bekommt das Ergebnis trotzdem");
  assert.deepEqual(await kurzfassung(id), [], "ein ausgeliefertes Ergebnis kommt nicht noch einmal");
});

test("bleibt die Auswertung endgültig aus, kommt der Anruf noch einmal ohne Zusammenfassung und danach nicht mehr", GRENZE, async (t) => {
  const id = "call_wieder_nie_ausgewertet";
  await ersterVersuchGescheitert(t, id);
  assert.deepEqual(await kurzfassung(id), [IN_AUSWERTUNG]);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 2 });
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await ergebnisDa(t, welt, id);
  const antwort = await abruf();
  assert.deepEqual(eintraegeZu(antwort, id).map((eintrag) => [eintrag.result_pending, eintrag.result_summary, eintrag.no_next_steps]), [[false, null, false]]);
  assert.doesNotMatch(zeileZu(antwort, id), KEINE_SCHRITTE, "ohne Auswertung ist nicht bekannt, ob etwas zu tun ist");
  assert.deepEqual(await kurzfassung(id), []);
});

for (const { fall, id, schritte, angaben } of [
  { fall: "mit nächstem Schritt", id: "call_zeile_mit_schritt", schritte: [RUECKRUF], angaben: ["person", "Bittet um Rückruf.", "agreed", "Dienstag geht.", "assistant", RUECKRUF.what, RUECKRUF.until] },
  { fall: "ohne nächste Schritte", id: "call_zeile_ohne_schritt", schritte: [], angaben: ["person", "Bittet um Rückruf.", "No next steps"] },
])
  test(`check_inbox und list_calls sagen dem Assistenten zu einem eingehenden Anruf ${fall} dasselbe, je Anruf in einer Zeile`, GRENZE, async (t) => {
    await eingehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell: {
      summary: "Bittet um\nRückruf.", reached: "person", counterparty_answer: { kind: "agreed", text: "Dienstag geht.", quote: "Dienstag passt" }, next_steps: schritte,
    } });
    const liste = await antwortVon(welt, "list_calls", { language: "de" });
    const posteingang = await abruf();
    const [eintrag] = eintraegeZu(posteingang, id);
    assert.deepEqual(ergebnisFelder("check_inbox", eintrag), ergebnisFelder("list_calls", eintragInListe(liste, id)));
    assert.deepEqual(["summary", "summary_unavailable"].filter((feld) => feld in eintrag), [], "die Zusammenfassung steht nur noch in result_summary");
    const zeile = zeileZu(posteingang, id);
    assert.ok(zeile.includes(eintrag.caller) && zeile.includes(eintrag.at), `Anrufer und Zeit stehen in der Zeile: ${zeile}`);
    for (const angabe of angaben) {
      assert.ok(zeileZu(liste, id).includes(angabe), `list_calls nennt „${angabe}“`);
      assert.equal(zeile.split(angabe).length, 2, `check_inbox nennt „${angabe}“ genau einmal: ${zeile}`);
    }
    const [{ text }] = posteingang.content;
    assert.equal(text.split("\n").length, posteingang.structuredContent.entries.length, "je Anruf eine Zeile, die Schritte stehen nicht zusätzlich als Aufgaben darunter");
  });

test("liefert check_inbox zwei Anrufe auf einmal, steht im Text jeder Anruf mit seiner Zusammenfassung in einer eigenen Zeile", GRENZE, async (t) => {
  await eingehendAusgewertet(t, welt, { id: "call_zeile_erster", zeilen: GESPRAECH, modell: { summary: "Bittet um Rückruf.", reached: "person" } });
  await eingehendAusgewertet(t, welt, { id: "call_zeile_zweiter", zeilen: GESPRAECH, modell: { summary: "Sagt den Termin ab.", reached: "person" } });
  const antwort = await abruf();
  assert.match(zeileZu(antwort, "call_zeile_erster"), /Bittet um Rückruf\./);
  assert.match(zeileZu(antwort, "call_zeile_zweiter"), /Sagt den Termin ab\./);
});

const VERDECKT = { id: "t_wieder_verdeckt", sub: "sub-wieder-verdeckt" };
const offenId = (stelle) => `call_offen_${String(stelle).padStart(2, "0")}`;
const alleOffenen = Array.from({ length: SEITENGROESSE }, (_, stelle) => offenId(stelle));

const imPosteingang = (id, stelle, felder) =>
  seedCall({
    id, tenantId: VERDECKT.id, direction: "inbound", status: "completed", inboxEntryAt: EINGETRAGEN, inboxSeenAt: null,
    startedAt: new Date(ERSTER_START_MS + stelle * MINUTE_MS).toISOString(), ...felder,
  });

test("stehen 20 Anrufe in Auswertung, kommen neuere Anrufe mit feststehendem Ergebnis trotzdem beim nächsten Abruf, und remaining zählt, was fehlt", START, async (t) => {
  const srv = await starteHermesAufPglite({
    env: { MULTI_TENANT: "true" },
    seed: seedState({
      tenants: [{ id: VERDECKT.id, status: "active", idpSubject: VERDECKT.sub }],
      calls: [
        ...alleOffenen.map((id, stelle) => imPosteingang(id, stelle, {})),
        imPosteingang("call_fertig", SEITENGROESSE, { summary: "Kurz.", result: { reached: "person", counterpartyAnswer: null, nextSteps: [] } }),
        imPosteingang("call_nie_ausgewertet", SEITENGROESSE + 1, {}),
      ],
    }),
  });
  t.after(() => srv.stop());
  await srv.sql("UPDATE call SET auswertung = 'offen' WHERE id = ANY($1)", [alleOffenen]);
  await srv.sql("UPDATE call SET auswertung = 'fertig' WHERE id = 'call_fertig'");
  const poll = async (koerper) => {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/inbox/poll`, {
      method: "POST", headers: { "content-type": "application/json", "x-internal-identity": VERDECKT.sub }, body: JSON.stringify(koerper),
    });
    assert.equal(antwort.status, HTTP_OK);
    const { entries, remaining } = await antwort.json();
    return { ids: entries.map((eintrag) => eintrag.call_id), remaining };
  };

  const nachBeginn = { ids: alleOffenen, remaining: 2 };
  const zweiteSeite = { ids: ["call_fertig", "call_nie_ausgewertet"], remaining: 0 };
  assert.deepEqual(await poll({ include_seen: true }), nachBeginn, "die Rückschau bleibt nach Anrufbeginn geordnet");
  assert.deepEqual(await poll({ include_seen: true, offset: SEITENGROESSE }), zweiteSeite);

  assert.deepEqual(await poll({}), { ids: ["call_fertig", "call_nie_ausgewertet", ...alleOffenen.slice(0, SEITENGROESSE - 2)], remaining: 2 });
  assert.deepEqual(await poll({}), { ids: alleOffenen, remaining: 0 }, "was in Auswertung ist, bleibt neu, die anderen sind verbraucht");
});
