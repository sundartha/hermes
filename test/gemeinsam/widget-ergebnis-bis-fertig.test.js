import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { testuhr } from "../helpers/widget-testuhr.js";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";

const KARTE = (await ausgelieferteWidgets()).call;
const ANRUF = "anruf_karte";
const ENDZUSTAENDE = ["completed", "failed", "cancelled"];
const OHNE_GESPRAECH = ["failed", "cancelled"];
const ABSTAND_S = 3;
const EINE_MINUTE_S = 60;
const WIRD_AUSGEWERTET = "Wird ausgewertet";
const NICHT_MEHR_AKTUALISIERT = "Nicht mehr aktualisiert";

const WIRD_NOCH_AUSGEWERTET = { result_summary: null, result_pending: true, reached: null, next_steps: [], no_next_steps: false };
const FERTIG = {
  result_summary: "Der Salon ruft wegen des Termins zurück.",
  result_pending: false,
  reached: "person",
  next_steps: [{ who: "customer", what: "Rückruf des Salons annehmen", until: null }],
  no_next_steps: false,
};
const NIE_AUSGEWERTET = { result_summary: null, result_pending: false, reached: "nobody", next_steps: [], no_next_steps: false };

const ANTWORT_VON_PLACE_CALL = { status: "dialing", to: "+4915112345678", objective: "Termin vereinbaren", recipient_name: null, duration_s: 0, last_transcript_lines: [], failure_reason: null, result_summary: null, deduplicated: false };
const KOPF_NACH = { completed: "Der Anruf ist beendet.", failed: "Niemand hat abgenommen.", cancelled: "Du hast den Anruf" };

const GRUND_NACH = { completed: [], failed: ["Grund", "Nicht erreicht"], cancelled: ["Grund", "Abgebrochen"] };
const NUR_AUSGEWERTET = [WIRD_AUSGEWERTET];
const NUR_NICHT_AKTUALISIERT = [NICHT_MEHR_AKTUALISIERT];
const OHNE_AUSWERTUNG = { completed: ["Niemand"], failed: ["Auftrag", "Termin vereinbaren"], cancelled: ["Niemand"] };
const ERGEBNIS_IM_FACH = ["Eine Person", "Der Salon ruft wegen des Termins zurück."];

const FEHLERANTWORTEN = [
  { art: "eine Fehlerantwort des Chat-Programms", antwort: { error: { code: -32000, message: "kaputt" } } },
  { art: "ein Fehler des Werkzeugs (isError)", antwort: { result: { isError: true, content: [{ type: "text", text: "kaputt" }] } } },
];

function karteMitAnruf(status, felder = {}) {
  const uhr = testuhr();
  const gesendet = [];
  const karte = anrufkarte(KARTE, {
    parent: { postMessage: (nachricht) => gesendet.push(nachricht) },
    ...uhr.browser,
  });
  const melde = (inhalt) => karte.melde({ _meta: anrufMeta("de"), structuredContent: { call_id: ANRUF, ...inhalt } });
  const anfragen = (werkzeug) => gesendet.filter(({ params }) => params?.name === werkzeug);
  melde({ status, objective: "Termin vereinbaren", failure_reason: status === "failed" ? "no-answer" : null, duration_s: 5, last_transcript_lines: [], ...felder });
  return {
    karte,
    melde,
    warte: uhr.warte,
    abrufe: (werkzeug) => anfragen(werkzeug).length,
    antworte: (werkzeug, antwort) => {
      const anfrage = anfragen(werkzeug).at(-1);
      assert.ok(anfrage, `beim Stand ${status} fragt die Karte ${werkzeug}`);
      karte.empfange({ jsonrpc: "2.0", id: anfrage.id, ...antwort });
    },
  };
}

function beendeterAnruf(status) {
  const { karte, melde, warte, abrufe, antworte: antworteAuf } = karteMitAnruf(status);
  const antworte = (antwort) => antworteAuf("get_call_result", antwort);
  return {
    melde,
    antworte,
    liefere: (ergebnis) => antworte({ result: { structuredContent: { call_id: ANRUF, ...ergebnis } } }),
    warte,
    abrufe: () => abrufe("get_call_result"),
    kopf: () => karte.text("[data-hud-phase]"),
    fach: () => karte.fach().filter((zeile) => !GRUND_NACH[status].includes(zeile)),
    schritteKnopf: () => karte.fussRechts().knopf,
    klappeSchritteAuf: () => {
      karte.schalteSchritteUm();
      return karte.sichtbar("next_steps") ? karte.text("[data-next-steps]") : "verborgen";
    },
  };
}

for (const status of ENDZUSTAENDE) {
  test(`Nach einem Anruf mit Ende ${status} steht „Wird ausgewertet“ da, bis das Ergebnis bei der elften Antwort von selbst erscheint, danach fragt die Karte nicht weiter`, () => {
    const karte = beendeterAnruf(status);
    for (let antwort = 1; antwort <= 10; antwort += 1) {
      karte.liefere(WIRD_NOCH_AUSGEWERTET);
      assert.deepEqual(karte.fach(), NUR_AUSGEWERTET, `Anzeige nach Antwort ${antwort}`);
      karte.warte(ABSTAND_S);
      assert.equal(karte.abrufe(), antwort + 1, `Abrufe ${ABSTAND_S} Sekunden nach Antwort ${antwort}`);
    }
    karte.liefere(FERTIG);
    karte.warte(EINE_MINUTE_S);
    assert.deepEqual(karte.fach(), ERGEBNIS_IM_FACH);
    assert.match(karte.klappeSchritteAuf(), /Rückruf des Salons annehmen/);
    assert.equal(karte.abrufe(), 11, "nach dem fertigen Ergebnis kommt kein weiterer Abruf");
  });

  test(`Liefert das Chat-Programm nach dem Ende ${status} die Antwort von place_call noch einmal, bleibt der Anruf beendet und das Ergebnis erscheint trotzdem von selbst`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(WIRD_NOCH_AUSGEWERTET);
    karte.melde(ANTWORT_VON_PLACE_CALL);
    assert.equal(karte.kopf(), KOPF_NACH[status]);
    assert.deepEqual(karte.fach(), NUR_AUSGEWERTET);
    karte.warte(ABSTAND_S);
    assert.equal(karte.abrufe(), 2, `Abrufe ${ABSTAND_S} Sekunden nach der wiederholten Antwort`);
    karte.liefere(FERTIG);
    assert.deepEqual(karte.fach(), ERGEBNIS_IM_FACH);
  });

  test(`Liefert das Chat-Programm die Antwort von place_call noch einmal, wenn das Ergebnis nach dem Ende ${status} schon dasteht, bleiben Ergebnis und nächste Schritte stehen`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(FERTIG);
    karte.melde(ANTWORT_VON_PLACE_CALL);
    karte.warte(EINE_MINUTE_S);
    assert.deepEqual(karte.fach(), ERGEBNIS_IM_FACH);
    assert.match(karte.klappeSchritteAuf(), /Rückruf des Salons annehmen/);
    assert.equal(karte.abrufe(), 1);
  });

  test(`Scheitert die Auswertung eines Anrufs mit Ende ${status} endgültig, steht statt „Wird ausgewertet“ „${OHNE_AUSWERTUNG[status][0]}“ da`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(WIRD_NOCH_AUSGEWERTET);
    assert.deepEqual(karte.fach(), NUR_AUSGEWERTET);
    karte.warte(ABSTAND_S);
    karte.liefere(NIE_AUSGEWERTET);
    assert.deepEqual(karte.fach(), OHNE_AUSWERTUNG[status]);
  });

  for (const { art, antwort } of FEHLERANTWORTEN) {
    test(`Kommt nach einem Anruf mit Ende ${status} dreimal in Folge ${art}, steht „Nicht mehr aktualisiert“ da und die Karte fragt nicht weiter`, () => {
      const karte = beendeterAnruf(status);
      karte.liefere(WIRD_NOCH_AUSGEWERTET);
      for (const fehler of [1, 2, 3]) {
        assert.deepEqual(karte.fach(), NUR_AUSGEWERTET, `Anzeige vor Fehler ${fehler}`);
        karte.warte(ABSTAND_S);
        assert.equal(karte.abrufe(), fehler + 1, `Abrufe vor Fehler ${fehler}`);
        karte.antworte(antwort);
      }
      karte.warte(EINE_MINUTE_S);
      assert.deepEqual(karte.fach(), NUR_NICHT_AKTUALISIERT);
      assert.equal(karte.abrufe(), 4, "nach dem dritten Fehler kommt kein weiterer Abruf");
    });
  }
}

for (const status of OHNE_GESPRAECH) {
  test(`Wurde ein Anruf mit Ende ${status} nie ausgewertet, steht im Fach nur „${OHNE_AUSWERTUNG[status][0]}“, und die Karte fragt nicht weiter`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(NIE_AUSGEWERTET);
    karte.warte(EINE_MINUTE_S);
    assert.deepEqual(karte.fach(), OHNE_AUSWERTUNG[status]);
    assert.deepEqual(karte.schritteKnopf(), []);
    assert.equal(karte.abrufe(), 1);
  });

  test(`Meldet das Chat-Programm nach dem Ergebnis noch einmal das Ende ${status}, bleibt das Ergebnis stehen`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(FERTIG);
    karte.melde({ status, failure_reason: status === "failed" ? "no-answer" : null, duration_s: 5, last_transcript_lines: [] });
    assert.deepEqual(karte.fach(), ERGEBNIS_IM_FACH);
    assert.equal(karte.abrufe(), 1);
  });
}

test("Hat niemand abgenommen und das Ergebnis lässt sich dreimal in Folge nicht laden, steht im Fach nur „Nicht mehr aktualisiert“ und im Fuß weiter die Uhrzeit des Anrufs", () => {
  const UM_16_07 = new Date(2026, 11, 24, 16, 7).toISOString();
  const { karte, warte, antworte } = karteMitAnruf("failed", { answered_at: null, duration_s: 0, started_at: UM_16_07 });
  antworte("get_call_result", FEHLERANTWORTEN[0].antwort);
  warte(ABSTAND_S);
  antworte("get_call_result", FEHLERANTWORTEN[0].antwort);
  warte(ABSTAND_S);
  antworte("get_call_result", FEHLERANTWORTEN[0].antwort);
  assert.deepEqual(karte.fach(), ["Nicht mehr aktualisiert"]);
  assert.deepEqual(karte.fussRechts().text, ["16:07"]);
});

test("Meldet auch das Chat-Programm „wird ausgewertet“, fragt die Karte trotzdem nur einmal alle drei Sekunden", () => {
  const karte = beendeterAnruf("completed");
  karte.liefere(WIRD_NOCH_AUSGEWERTET);
  karte.melde(WIRD_NOCH_AUSGEWERTET);
  karte.warte(ABSTAND_S);
  assert.equal(karte.abrufe(), 2);
});

test("Liefert das Chat-Programm das fertige Ergebnis, während die Karte noch fragt, bleibt es trotz einer späten Fehlerantwort stehen und die Karte fragt nicht weiter", () => {
  const karte = beendeterAnruf("cancelled");
  karte.liefere(WIRD_NOCH_AUSGEWERTET);
  karte.warte(ABSTAND_S);
  karte.melde(FERTIG);
  karte.antworte(FEHLERANTWORTEN[0].antwort);
  karte.warte(EINE_MINUTE_S);
  assert.deepEqual(karte.fach(), ERGEBNIS_IM_FACH);
  assert.equal(karte.abrufe(), 2);
});

test("Liefert das Chat-Programm das fertige Ergebnis, bevor die nächste Nachfrage fällig ist, entfällt diese Nachfrage", () => {
  const karte = beendeterAnruf("completed");
  karte.liefere(WIRD_NOCH_AUSGEWERTET);
  karte.melde(FERTIG);
  karte.warte(EINE_MINUTE_S);
  assert.deepEqual(karte.fach(), ERGEBNIS_IM_FACH);
  assert.equal(karte.abrufe(), 1);
});

test("Liefert das Chat-Programm das fertige Ergebnis, während die Karte noch fragt, bleibt es trotz einer späten Antwort „wird ausgewertet“ stehen und die Karte fragt nicht weiter", () => {
  const karte = beendeterAnruf("completed");
  karte.liefere(WIRD_NOCH_AUSGEWERTET);
  karte.warte(ABSTAND_S);
  karte.melde(FERTIG);
  karte.liefere(WIRD_NOCH_AUSGEWERTET);
  karte.warte(EINE_MINUTE_S);
  assert.deepEqual(karte.fach(), ERGEBNIS_IM_FACH);
  assert.match(karte.klappeSchritteAuf(), /Rückruf des Salons annehmen/);
  assert.equal(karte.abrufe(), 2);
});

test("Scheitert während des Gesprächs eine Abfrage des Anrufstands, fragt die Karte deshalb nicht nach dem Ergebnis", () => {
  const karte = karteMitAnruf("in_progress");
  karte.antworte("get_call_status", { result: { structuredContent: { call_id: ANRUF, status: "in_progress" } } });
  karte.warte(5);
  assert.equal(karte.abrufe("get_call_status"), 2, "die Karte fragt den Anrufstand sofort und nach 5 Sekunden wieder ab");
  karte.antworte("get_call_status", FEHLERANTWORTEN[0].antwort);
  karte.warte(4);
  assert.equal(karte.abrufe("get_call_result"), 0, "Abrufe des Ergebnisses während des Gesprächs");
});
