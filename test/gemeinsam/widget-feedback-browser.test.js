import assert from "node:assert/strict";
import { before, describe, test } from "node:test";

import { beschriftungenFuer } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const SKIP = chrome ? false : OHNE_CHROMIUM;
const KARTEN = ["call", "calls", "my-number", "agent-status"];
const DEUTSCH = { "hermes/locale": "de", "hermes/labels": beschriftungenFuer("de") };
const ANRUF = { call_id: "c1", to: "+492115550142", recipient_name: "Praxis Weber", objective: "Termin am Freitag", duration_s: 42, last_transcript_lines: [], failure_reason: null };
const STAND = {
  call: { ...ANRUF, status: "completed" },
  calls: { calls: [] },
  "my-number": { number: "+492115550142", numberStatusText: "" },
  "agent-status": { number: "+492115550142", owner: "Erika", callsThisMonth: 4, planUsagePercent: 38, permissions: "–", statusLine: "", numberStatusText: "" },
};
const ANGEKOMMEN = { structuredContent: { received: true, reply_by_email: false }, content: [] };
const GESCHEITERT = { isError: true, content: [{ type: "text", text: "Not sent" }] };

const ABLAUF = `async (doc) => {
  const { schritte, antwort } = __ANGABEN__;
  const gesendet = [];
  const unbeantwortet = [];
  const fenster = doc.defaultView;
  const wecker = new Map();
  const loescheEchten = fenster.clearTimeout.bind(fenster);
  let jetzt = 0;
  let kennung = 1_000_000;
  fenster.setTimeout = (rueckruf, frist = 0, ...werte) => { kennung += 1; wecker.set(kennung, { um: jetzt + frist, laeute: () => rueckruf(...werte) }); return kennung; };
  fenster.clearTimeout = (alt) => { if (!wecker.delete(alt)) loescheEchten(alt); };
  const sage = (nachricht) => new Promise((angekommen) => {
    fenster.addEventListener("message", angekommen, { once: true });
    fenster.postMessage({ jsonrpc: "2.0", ...nachricht }, "*");
  });
  window.addEventListener("message", ({ data: m }) => {
    if (m?.method !== "tools/call" || m.params.name !== "send_feedback") return;
    gesendet.push(m.params.arguments);
    if (antwort) sage({ id: m.id, result: antwort });
    else unbeantwortet.push(m.id);
  });
  const bild = () => new Promise((fertig) => requestAnimationFrame(() => requestAnimationFrame(fertig)));
  const zuSehen = (el) => el.checkVisibility({ visibilityProperty: true });
  const knopf = (name) => [...doc.querySelectorAll("button")].find((el) => zuSehen(el) && el.textContent === name);
  const tue = {
    klicke: (name) => { const ziel = knopf(name); if (!ziel) throw new Error("Knopf fehlt: " + name); ziel.focus(); ziel.click(); },
    schreibe: (text) => { const ziel = doc.querySelector("textarea"); ziel.focus(); ziel.select(); doc.execCommand("insertText", false, text); },
    hake: () => doc.querySelector("input[type=checkbox]").click(),
    taste: (key) => doc.activeElement.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key, bubbles: true })),
    verlasseKnopf: () => doc.activeElement.blur(),
    warteSekunden: (sekunden) => {
      jetzt += sekunden * 1000;
      for (const [nummer, { um, laeute }] of [...wecker]) if (um <= jetzt && wecker.delete(nummer)) laeute();
    },
    antworte: (result) => sage({ id: unbeantwortet.shift(), result }),
    werkzeugergebnis: (params) => sage({ method: "ui/notifications/tool-result", params }),
  };
  for (const [was, wert] of schritte) { await tue[was](wert); await bild(); await bild(); }
  const karte = doc.querySelector(".w").getBoundingClientRect();
  const feld = doc.querySelector("textarea");
  const inKarte = (el) => { const r = el.getBoundingClientRect(); return r.left >= karte.left && r.right <= karte.right && r.top >= karte.top && r.bottom <= karte.bottom; };
  const teile = [...doc.querySelectorAll("button, textarea, h2, label, [role=alert]")].filter(zuSehen);
  const blatt = feld?.closest("section");
  const imBlatt = (auswahl) => [...(blatt?.querySelectorAll(auswahl) ?? [])].find(zuSehen);
  const schrift = (auswahl) => { const el = imBlatt(auswahl); return el ? fenster.getComputedStyle(el).fontSize : null; };
  const name = (el) => (el?.ariaLabelledByElements ?? []).map((titel) => titel.textContent).join();
  const senden = imBlatt("button");
  const mitte = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
  return {
    gesendet,
    namen: { feld: name(feld), bereich: name(blatt), kaestchen: imBlatt("input")?.labels[0]?.textContent },
    tuerOffen: doc.querySelector(".marke button[aria-expanded]")?.getAttribute("aria-expanded"),
    sendenGesperrt: senden?.getAttribute("aria-disabled") === "true",
    schrift: { frage: schrift("h2"), kaestchen: schrift("label"), meldung: schrift("[role=alert]"), dank: schrift("[role=status]") },
    sendenKnopf: senden && {
      hoehe: senden.getBoundingClientRect().height,
      rund: parseFloat(fenster.getComputedStyle(senden).borderTopLeftRadius) >= senden.getBoundingClientRect().height / 2,
      nebenKaestchen: Math.abs(mitte(senden) - mitte(imBlatt("input"))) <= 1,
    },
    feldHoehe: feld ? feld.getBoundingClientRect().height : 0,
    knoepfe: [...doc.querySelectorAll("button")].filter(zuSehen).map((el) => el.textContent),
    ueberschrift: [...doc.querySelectorAll("h1, h2, .nummer, .nutzung")].filter(zuSehen).map((el) => el.tagName === "H2" ? el.textContent : "Karte").join(),
    meldung: [...doc.querySelectorAll("[role=alert], [role=status]")].filter(zuSehen).map((el) => el.textContent).join(""),
    text: feld && zuSehen(feld) ? feld.value : null,
    fokus: doc.activeElement.tagName,
    ausserhalb: teile.filter((el) => !inKarte(el)).map((el) => el.tagName + " " + el.textContent),
    hoehe: karte.height,
  };
}`;

let widgets;

before(async () => {
  widgets = await ausgelieferteWidgets();
});

async function spiele({ karte = "call", breite = 440, schritte = [], antwort = ANGEKOMMEN, stand = STAND[karte], meta }) {
  const messung = ABLAUF.replace("__ANGABEN__", () => JSON.stringify({ schritte, antwort }));
  const werkzeugergebnis = { structuredContent: stand, _meta: meta };
  const [gesehen] = await zeigeKarten(chrome, [{ html: widgets[karte], breite, bewegung: "reduce", werkzeugergebnis }], messung);
  return gesehen;
}

describe("Feedback aus der Karte im Chat", { skip: SKIP, timeout: 300_000 }, () => {
  for (const karte of KARTEN) {
    test(`Karte ${karte}: Der Nutzer schreibt uns, liest danach einen Dank und was angekommen ist`, async () => {
      const gesehen = await spiele({ karte, schritte: [["klicke", "Send feedback"], ["schreibe", " Mehr Sprachen bitte. "], ["klicke", "Send"]] });

      assert.deepEqual(gesehen.gesendet, [{ feedback: "Mehr Sprachen bitte.", language: "en", reply_by_email: false }]);
      assert.equal(gesehen.ueberschrift, "Thank you.");
      assert.equal(gesehen.text.trim(), "Mehr Sprachen bitte.");
      assert.equal(gesehen.meldung, "Your feedback has reached the Hermes team.");
      assert.deepEqual(gesehen.knoepfe, ["Back"]);
    });

    for (const breite of [304, 440]) {
      test(`Karte ${karte}, ${breite} px: Das offene Blatt passt ganz in die Karte und deckt alles andere ab, auch auf Deutsch`, async () => {
        const { ausserhalb, knoepfe, ueberschrift, fokus } = await spiele({ karte, breite, meta: DEUTSCH, schritte: [["klicke", "Feedback senden"]] });

        assert.deepEqual({ ausserhalb, knoepfe, ueberschrift, fokus }, { ausserhalb: [], knoepfe: ["Zurück", "Senden"], ueberschrift: "Was möchtest du uns sagen?", fokus: "TEXTAREA" });
      });
    }
  }

  test("Der Nutzer erlaubt eine Antwort per E-Mail: Das geht mit", async () => {
    const { gesendet } = await spiele({ schritte: [["klicke", "Send feedback"], ["schreibe", "Ruft mich nicht an, schreibt."], ["hake"], ["klicke", "Send"]] });
    assert.deepEqual(gesendet, [{ feedback: "Ruft mich nicht an, schreibt.", language: "en", reply_by_email: true }]);
  });

  test("Das Senden scheitert: Der Text bleibt stehen, der Nutzer liest, was er tun kann, und kann es noch einmal versuchen", async () => {
    const { ueberschrift, meldung, text, gesendet } = await spiele({
      antwort: GESCHEITERT,
      schritte: [["klicke", "Send feedback"], ["schreibe", "Noch da?"], ["klicke", "Send"], ["klicke", "Send"]],
    });
    assert.deepEqual({ ueberschrift, text, versuche: gesendet.length }, { ueberschrift: "What would you like to tell us?", text: "Noch da?", versuche: 2 });
    assert.equal(meldung, "Not sent. Please try again later, and leave out passwords and card numbers. If it still fails, refresh or reconnect Hermes in your assistant's settings.");
  });

  test("Nach dem Scheitern ist „Send“ wieder frei, und der Nutzer kann seinen Text ändern", async () => {
    const { text, sendenGesperrt } = await spiele({ antwort: GESCHEITERT, schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"], ["schreibe", "Zwei"]] });
    assert.deepEqual({ text, sendenGesperrt }, { text: "Zwei", sendenGesperrt: false });
  });

  for (const breite of [304, 440]) {
    test(`Das Senden scheitert in der kleinsten Karte, ${breite} px, auf Deutsch: Meldung und Knopf bleiben ganz in der Karte, vom eigenen Text sind zwei Zeilen zu sehen`, async () => {
      const { ausserhalb, meldung, feldHoehe } = await spiele({
        karte: "agent-status",
        breite,
        meta: DEUTSCH,
        antwort: GESCHEITERT,
        schritte: [["klicke", "Feedback senden"], ["schreibe", "Noch da?"], ["klicke", "Senden"]],
      });
      assert.deepEqual({ ausserhalb, meldung }, {
        ausserhalb: [],
        meldung: "Nicht gesendet. Bitte versuch es später noch einmal und lass Passwörter und Kartennummern weg. Klappt es weiterhin nicht, aktualisiere Hermes in den Einstellungen deines Assistenten oder verbinde es neu.",
      });
      assert.ok(feldHoehe >= 46, `Textfeld ${String(feldHoehe)} px hoch, zwei Zeilen brauchen 46 px`);
    });
  }

  test("Solange die Antwort aussteht, schickt ein zweiter Klick nichts doppelt, „Send“ ist als gesperrt gemeldet und der Text lässt sich nicht ändern", async () => {
    const { gesendet, sendenGesperrt, text } = await spiele({ antwort: null, schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"], ["klicke", "Send"], ["schreibe", "Zwei"]] });
    assert.deepEqual({ versuche: gesendet.length, sendenGesperrt, text }, { versuche: 1, sendenGesperrt: true, text: "Eins" });
  });

  test("59 Sekunden ohne Antwort: Der Nutzer liest noch keine Fehlermeldung", async () => {
    const { meldung, sendenGesperrt } = await spiele({ antwort: null, schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"], ["warteSekunden", 59]] });
    assert.deepEqual({ meldung, sendenGesperrt }, { meldung: "", sendenGesperrt: true });
  });

  test("60 Sekunden ohne Antwort: Der Nutzer liest, dass nichts gesendet wurde, sein Text ist noch da und „Send“ wieder frei", async () => {
    const { meldung, text, sendenGesperrt } = await spiele({ antwort: null, schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"], ["warteSekunden", 60]] });
    assert.match(meldung, /^Not sent\./);
    assert.deepEqual({ text, sendenGesperrt }, { text: "Eins", sendenGesperrt: false });
  });

  test("Kam 60 Sekunden lang keine Antwort, kann der Nutzer den Text ändern und noch einmal senden", async () => {
    const { gesendet } = await spiele({ antwort: null, schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"], ["warteSekunden", 60], ["schreibe", "Zwei"], ["klicke", "Send"]] });
    assert.deepEqual(gesendet.map(({ feedback }) => feedback), ["Eins", "Zwei"]);
  });

  test("Nach dem Dank steht der Fokus auf „Back“, und der gesendete Text lässt sich nicht mehr ändern", async () => {
    const gesendet = [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"]];
    const { knoepfe, fokus } = await spiele({ schritte: gesendet });
    const { text } = await spiele({ schritte: [...gesendet, ["schreibe", "Zwei"]] });
    assert.deepEqual({ knoepfe, fokus, text }, { knoepfe: ["Back"], fokus: "BUTTON", text: "Eins" });
  });

  test("Eine Minute nach dem Dank steht der Dank noch da und keine Fehlermeldung", async () => {
    const { meldung } = await spiele({ schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"], ["warteSekunden", 60]] });
    assert.equal(meldung, "Your feedback has reached the Hermes team.");
  });

  test("Hat der Nutzer das Blatt vor der Antwort geschlossen und ist woanders, holt die Antwort den Fokus nicht zurück", async () => {
    const { gesendet, fokus } = await spiele({
      antwort: null,
      schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"], ["klicke", "Back"], ["verlasseKnopf"], ["antworte", ANGEKOMMEN]],
    });
    assert.deepEqual({ versuche: gesendet.length, fokus }, { versuche: 1, fokus: "BODY" });
  });
});

describe("Das Feedback-Blatt öffnen, schließen und noch einmal benutzen", { skip: SKIP, timeout: 300_000 }, () => {
  test("Ohne Text wird nichts geschickt, der Cursor steht wieder im Feld", async () => {
    const { gesendet, fokus } = await spiele({ schritte: [["klicke", "Send feedback"], ["schreibe", "  "], ["klicke", "Send"]] });
    assert.deepEqual({ gesendet, fokus }, { gesendet: [], fokus: "TEXTAREA" });
  });

  for (const [weg, schritt] of [["„Back“", ["klicke", "Back"]], ["Escape", ["taste", "Escape"]]]) {
    test(`${weg} schließt das Blatt: Die Anrufkarte steht da wie vorher und ist gleich hoch, ein angefangener Text ist beim nächsten Öffnen noch da`, async () => {
      const vorher = await spiele({});
      const zu = await spiele({ schritte: [["klicke", "Send feedback"], ["schreibe", "Angefangen"], schritt] });
      const wiederOffen = await spiele({ schritte: [["klicke", "Send feedback"], ["schreibe", "Angefangen"], schritt, ["klicke", "Send feedback"]] });

      assert.deepEqual({ ueberschrift: zu.ueberschrift, knoepfe: zu.knoepfe, hoehe: zu.hoehe, fokus: zu.fokus }, { ueberschrift: "Karte", knoepfe: ["Send feedback"], hoehe: vorher.hoehe, fokus: "BUTTON" });
      assert.equal(wiederOffen.text, "Angefangen");
      assert.equal(wiederOffen.hoehe, vorher.hoehe);
    });
  }

  test("Ein Buchstabe im Feld schließt das Blatt nicht", async () => {
    const { knoepfe } = await spiele({ schritte: [["klicke", "Send feedback"], ["taste", "a"]] });
    assert.deepEqual(knoepfe, ["Back", "Send"]);
  });

  test("Zeigt die Karte Deutsch, geht das Feedback als deutsches hinaus", async () => {
    const { gesendet } = await spiele({ meta: DEUTSCH, schritte: [["klicke", "Feedback senden"], ["schreibe", "Mehr Sprachen bitte."], ["klicke", "Senden"]] });
    assert.deepEqual(gesendet, [{ feedback: "Mehr Sprachen bitte.", language: "de", reply_by_email: false }]);
  });

  for (const { wann, schritte } of [
    { wann: "bei offenem Blatt", schritte: [["klicke", "Send feedback"]] },
    { wann: "nach Dank, „Back“ und erneutem Öffnen", schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"], ["klicke", "Back"], ["klicke", "Send feedback"]] },
  ]) {
    test(`Die deutsche Beschriftung kommt erst ${wann}: Das ganze Blatt steht auf Deutsch da, ohne Meldung`, async () => {
      const { ueberschrift, knoepfe, namen, meldung } = await spiele({ schritte: [...schritte, ["werkzeugergebnis", { structuredContent: STAND.call, _meta: DEUTSCH }]] });
      assert.deepEqual({ ueberschrift, knoepfe, kaestchen: namen.kaestchen, meldung }, {
        ueberschrift: "Was möchtest du uns sagen?",
        knoepfe: ["Zurück", "Senden"],
        kaestchen: "Ihr dürft mir per E-Mail antworten",
        meldung: "",
      });
    });
  }

  test("Ein zweites Feedback geht hinaus wie das erste, die Mailerlaubnis gilt dafür nicht weiter", async () => {
    const { gesendet } = await spiele({
      schritte: [["klicke", "Send feedback"], ["schreibe", "Erstes"], ["hake"], ["klicke", "Send"], ["klicke", "Back"], ["klicke", "Send feedback"], ["schreibe", "Zweites"], ["klicke", "Send"]],
    });
    assert.deepEqual(gesendet, [
      { feedback: "Erstes", language: "en", reply_by_email: true },
      { feedback: "Zweites", language: "en", reply_by_email: false },
    ]);
  });

  test("Nach dem Dank und „Back“ ist das Feld für das nächste Feedback leer", async () => {
    const { text, meldung } = await spiele({ schritte: [["klicke", "Send feedback"], ["schreibe", "Erstes"], ["klicke", "Send"], ["klicke", "Back"], ["klicke", "Send feedback"]] });
    assert.deepEqual({ text, meldung }, { text: "", meldung: "" });
  });

  test("Während Hermes telefoniert, steht nur „Cancel call“ da und kein Feedback-Knopf", async () => {
    const { knoepfe } = await spiele({ stand: { ...ANRUF, status: "in_progress" } });
    assert.deepEqual(knoepfe, ["Cancel call"]);
  });
});

describe("Das Feedback-Blatt für Screenreader und Auge", { skip: SKIP, timeout: 300_000 }, () => {
  test("Der Screenreader nennt beim Textfeld und beim Bereich die Frage, am Kästchen steht, was es erlaubt", async () => {
    const { namen } = await spiele({ schritte: [["klicke", "Send feedback"]] });
    assert.deepEqual(namen, { feld: "What would you like to tell us?", bereich: "What would you like to tell us?", kaestchen: "You may answer me by email" });
  });

  for (const { wann, schritte, offen } of [
    { wann: "Vor dem Öffnen", schritte: [], offen: "false" },
    { wann: "Bei offenem Blatt", schritte: [["klicke", "Send feedback"]], offen: "true" },
    { wann: "Nach „Back“", schritte: [["klicke", "Send feedback"], ["klicke", "Back"]], offen: "false" },
  ]) {
    test(`${wann} erfährt der Screenreader am Knopf: aufgeklappt = ${offen}`, async () => {
      assert.equal((await spiele({ schritte })).tuerOffen, offen);
    });
  }

  test("Das offene Blatt ist gestaltet: große Frage, hohes Textfeld, runder Senden-Knopf neben dem Kästchen", async () => {
    const { schrift, sendenKnopf, feldHoehe } = await spiele({ schritte: [["klicke", "Send feedback"]] });
    assert.deepEqual({ frage: schrift.frage, kaestchen: schrift.kaestchen, sendenKnopf }, {
      frage: "40px",
      kaestchen: "13px",
      sendenKnopf: { hoehe: 44, rund: true, nebenKaestchen: true },
    });
    assert.ok(feldHoehe > 150, `Textfeld ${String(feldHoehe)} px hoch, erwartet über 150 px`);
  });

  for (const { was, antwort, teil } of [
    { was: "Die Fehlermeldung", antwort: GESCHEITERT, teil: "meldung" },
    { was: "Der Dank", antwort: ANGEKOMMEN, teil: "dank" },
  ]) {
    test(`${was} steht in 14 px Schrift da`, async () => {
      const { schrift } = await spiele({ antwort, schritte: [["klicke", "Send feedback"], ["schreibe", "Eins"], ["klicke", "Send"]] });
      assert.equal(schrift[teil], "14px");
    });
  }
});
