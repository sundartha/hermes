import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarte } from "../helpers/anrufkarte-ergebniszeile.js";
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

const FEHLERANTWORTEN = [
  { art: "eine Fehlerantwort des Chat-Programms", antwort: { error: { code: -32000, message: "kaputt" } } },
  { art: "ein Fehler des Werkzeugs (isError)", antwort: { result: { isError: true, content: [{ type: "text", text: "kaputt" }] } } },
];

function testuhr() {
  let jetztMs = 0;
  let nummer = 0;
  const gestellt = new Map();
  const stelle = (wiederholt) => (rueckruf, ms) => {
    nummer += 1;
    gestellt.set(nummer, { rueckruf, faelligMs: jetztMs + ms, abstandMs: wiederholt ? ms : null });
    return nummer;
  };
  const loesche = (kennung) => gestellt.delete(kennung);
  const eineSekunde = () => {
    jetztMs += 1000;
    for (const [kennung, { rueckruf, faelligMs, abstandMs }] of [...gestellt]) {
      if (faelligMs > jetztMs || !gestellt.has(kennung)) continue;
      if (abstandMs === null) gestellt.delete(kennung);
      else gestellt.set(kennung, { rueckruf, faelligMs: jetztMs + abstandMs, abstandMs });
      rueckruf();
    }
  };
  return {
    browser: { setTimeout: stelle(false), clearTimeout: loesche, setInterval: stelle(true), clearInterval: loesche },
    warte: (sekunden) => {
      for (let i = 0; i < sekunden; i += 1) eineSekunde();
    },
  };
}

function karteMitAnruf(status) {
  const uhr = testuhr();
  const gesendet = [];
  const karte = anrufkarte(KARTE, {
    parent: { postMessage: (nachricht) => gesendet.push(nachricht) },
    ...uhr.browser,
  });
  const melde = (inhalt) => karte.melde({ _meta: anrufMeta("de"), structuredContent: { call_id: ANRUF, ...inhalt } });
  const anfragen = (werkzeug) => gesendet.filter(({ params }) => params?.name === werkzeug);
  melde({ status, failure_reason: null, duration_s: 5, last_transcript_lines: [] });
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
    ergebnis: () => (karte.sichtbar("summary") ? karte.text('[data-mcp="result_summary"]') : "verborgen"),
    schritte: () => (karte.sichtbar("next_steps") ? karte.text("[data-next-steps]") : "verborgen"),
  };
}

for (const status of ENDZUSTAENDE) {
  test(`Nach einem Anruf mit Ende ${status} steht „Wird ausgewertet“ da, bis das Ergebnis bei der elften Antwort von selbst erscheint, danach fragt die Karte nicht weiter`, () => {
    const karte = beendeterAnruf(status);
    for (let antwort = 1; antwort <= 10; antwort += 1) {
      karte.liefere(WIRD_NOCH_AUSGEWERTET);
      assert.equal(karte.ergebnis(), WIRD_AUSGEWERTET, `Anzeige nach Antwort ${antwort}`);
      karte.warte(ABSTAND_S);
      assert.equal(karte.abrufe(), antwort + 1, `Abrufe ${ABSTAND_S} Sekunden nach Antwort ${antwort}`);
    }
    karte.liefere(FERTIG);
    karte.warte(EINE_MINUTE_S);
    assert.equal(karte.ergebnis(), "Der Salon ruft wegen des Termins zurück.");
    assert.match(karte.schritte(), /Rückruf des Salons annehmen/);
    assert.equal(karte.abrufe(), 11, "nach dem fertigen Ergebnis kommt kein weiterer Abruf");
  });

  test(`Liefert das Chat-Programm nach dem Ende ${status} die Antwort von place_call noch einmal, bleibt der Anruf beendet und das Ergebnis erscheint trotzdem von selbst`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(WIRD_NOCH_AUSGEWERTET);
    karte.melde(ANTWORT_VON_PLACE_CALL);
    assert.equal(karte.kopf(), KOPF_NACH[status]);
    assert.equal(karte.ergebnis(), WIRD_AUSGEWERTET);
    karte.warte(ABSTAND_S);
    assert.equal(karte.abrufe(), 2, `Abrufe ${ABSTAND_S} Sekunden nach der wiederholten Antwort`);
    karte.liefere(FERTIG);
    assert.equal(karte.ergebnis(), "Der Salon ruft wegen des Termins zurück.");
  });

  test(`Liefert das Chat-Programm die Antwort von place_call noch einmal, wenn das Ergebnis nach dem Ende ${status} schon dasteht, bleiben Ergebnis und nächste Schritte stehen`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(FERTIG);
    karte.melde(ANTWORT_VON_PLACE_CALL);
    karte.warte(EINE_MINUTE_S);
    assert.equal(karte.ergebnis(), "Der Salon ruft wegen des Termins zurück.");
    assert.match(karte.schritte(), /Rückruf des Salons annehmen/);
    assert.equal(karte.abrufe(), 1);
  });

  test(`Scheitert die Auswertung eines Anrufs mit Ende ${status} endgültig, verschwindet „Wird ausgewertet“ wieder`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(WIRD_NOCH_AUSGEWERTET);
    assert.equal(karte.ergebnis(), WIRD_AUSGEWERTET);
    karte.warte(ABSTAND_S);
    karte.liefere(NIE_AUSGEWERTET);
    assert.equal(karte.ergebnis(), "verborgen");
  });

  for (const { art, antwort } of FEHLERANTWORTEN) {
    test(`Kommt nach einem Anruf mit Ende ${status} dreimal in Folge ${art}, steht „Nicht mehr aktualisiert“ da und die Karte fragt nicht weiter`, () => {
      const karte = beendeterAnruf(status);
      karte.liefere(WIRD_NOCH_AUSGEWERTET);
      for (const fehler of [1, 2, 3]) {
        assert.equal(karte.ergebnis(), WIRD_AUSGEWERTET, `Anzeige vor Fehler ${fehler}`);
        karte.warte(ABSTAND_S);
        assert.equal(karte.abrufe(), fehler + 1, `Abrufe vor Fehler ${fehler}`);
        karte.antworte(antwort);
      }
      karte.warte(EINE_MINUTE_S);
      assert.equal(karte.ergebnis(), NICHT_MEHR_AKTUALISIERT);
      assert.equal(karte.abrufe(), 4, "nach dem dritten Fehler kommt kein weiterer Abruf");
    });
  }
}

for (const status of OHNE_GESPRAECH) {
  test(`Wurde ein Anruf mit Ende ${status} nie ausgewertet, bleibt die Zeile „Ergebnis“ verborgen und die Karte fragt nicht weiter`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(NIE_AUSGEWERTET);
    karte.warte(EINE_MINUTE_S);
    assert.equal(karte.ergebnis(), "verborgen");
    assert.equal(karte.schritte(), "verborgen");
    assert.equal(karte.abrufe(), 1);
  });

  test(`Meldet das Chat-Programm nach dem Ergebnis noch einmal das Ende ${status}, bleibt das Ergebnis stehen`, () => {
    const karte = beendeterAnruf(status);
    karte.liefere(FERTIG);
    karte.melde({ status, failure_reason: null, duration_s: 5, last_transcript_lines: [] });
    assert.equal(karte.ergebnis(), "Der Salon ruft wegen des Termins zurück.");
    assert.equal(karte.abrufe(), 1);
  });
}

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
  assert.equal(karte.ergebnis(), "Der Salon ruft wegen des Termins zurück.");
  assert.equal(karte.abrufe(), 2);
});

test("Liefert das Chat-Programm das fertige Ergebnis, bevor die nächste Nachfrage fällig ist, entfällt diese Nachfrage", () => {
  const karte = beendeterAnruf("completed");
  karte.liefere(WIRD_NOCH_AUSGEWERTET);
  karte.melde(FERTIG);
  karte.warte(EINE_MINUTE_S);
  assert.equal(karte.ergebnis(), "Der Salon ruft wegen des Termins zurück.");
  assert.equal(karte.abrufe(), 1);
});

test("Liefert das Chat-Programm das fertige Ergebnis, während die Karte noch fragt, bleibt es trotz einer späten Antwort „wird ausgewertet“ stehen und die Karte fragt nicht weiter", () => {
  const karte = beendeterAnruf("completed");
  karte.liefere(WIRD_NOCH_AUSGEWERTET);
  karte.warte(ABSTAND_S);
  karte.melde(FERTIG);
  karte.liefere(WIRD_NOCH_AUSGEWERTET);
  karte.warte(EINE_MINUTE_S);
  assert.equal(karte.ergebnis(), "Der Salon ruft wegen des Termins zurück.");
  assert.match(karte.schritte(), /Rückruf des Salons annehmen/);
  assert.equal(karte.abrufe(), 2);
});

test("Scheitert während des Gesprächs eine Abfrage des Anrufstands, fragt die Karte deshalb nicht nach dem Ergebnis", () => {
  const karte = karteMitAnruf("in_progress");
  karte.warte(5);
  assert.equal(karte.abrufe("get_call_status"), 1, "nach 5 Sekunden fragt die Karte den Anrufstand ab");
  karte.antworte("get_call_status", FEHLERANTWORTEN[0].antwort);
  karte.warte(4);
  assert.equal(karte.abrufe("get_call_result"), 0, "Abrufe des Ergebnisses während des Gesprächs");
});
