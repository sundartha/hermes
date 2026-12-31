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
  window.addEventListener("message", ({ data: m }) => {
    if (m?.method !== "tools/call" || m.params.name !== "send_feedback") return;
    gesendet.push(m.params.arguments);
    if (antwort) frame.contentWindow.postMessage({ jsonrpc: "2.0", id: m.id, result: antwort }, "*");
  });
  const bild = () => new Promise((fertig) => requestAnimationFrame(() => requestAnimationFrame(fertig)));
  const zuSehen = (el) => el.checkVisibility({ visibilityProperty: true });
  const knopf = (name) => [...doc.querySelectorAll("button")].find((el) => zuSehen(el) && el.textContent === name);
  const tue = {
    klicke: (name) => { const ziel = knopf(name); if (!ziel) throw new Error("Knopf fehlt: " + name); ziel.click(); },
    schreibe: (text) => { doc.querySelector("textarea").value = text; },
    hake: () => doc.querySelector("input[type=checkbox]").click(),
    taste: (key) => doc.activeElement.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key, bubbles: true })),
  };
  for (const [was, wert] of schritte) { tue[was](wert); await bild(); await bild(); }
  const karte = doc.querySelector(".w").getBoundingClientRect();
  const feld = doc.querySelector("textarea");
  const inKarte = (el) => { const r = el.getBoundingClientRect(); return r.left >= karte.left && r.right <= karte.right && r.top >= karte.top && r.bottom <= karte.bottom; };
  const teile = [...doc.querySelectorAll("button, textarea, h2, label, [role=alert]")].filter(zuSehen);
  return {
    gesendet,
    knoepfe: [...doc.querySelectorAll("button")].filter(zuSehen).map((el) => el.textContent),
    ueberschrift: [...doc.querySelectorAll("h1, h2, .nummer, .nutzung")].filter(zuSehen).map((el) => el.tagName === "H2" ? el.textContent : "Karte").join(),
    meldung: [...doc.querySelectorAll("[role=alert], [role=status]")].filter(zuSehen).map((el) => el.textContent).join(""),
    text: feld && zuSehen(feld) ? feld.value : null,
    fokus: doc.activeElement.tagName,
    feldHoehe: feld ? feld.getBoundingClientRect().height : 0,
    ausserhalb: teile.filter((el) => !inKarte(el)).map((el) => el.tagName + " " + el.textContent),
    hoehe: karte.height,
  };
}`;

let widgets;

async function spiele({ karte = "call", breite = 440, schritte = [], antwort = ANGEKOMMEN, stand = STAND[karte], meta }) {
  const messung = ABLAUF.replace("__ANGABEN__", () => JSON.stringify({ schritte, antwort }));
  const werkzeugergebnis = { structuredContent: stand, _meta: meta };
  const [gesehen] = await zeigeKarten(chrome, [{ html: widgets[karte], breite, bewegung: "reduce", werkzeugergebnis }], messung);
  return gesehen;
}

describe("Feedback aus der Karte im Chat", { skip: SKIP, timeout: 300_000 }, () => {
  before(async () => {
    widgets = await ausgelieferteWidgets();
  });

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

  test("Solange die Antwort aussteht, schickt ein zweiter Klick nichts doppelt", async () => {
    const { gesendet } = await spiele({ antwort: null, schritte: [["klicke", "Send feedback"], ["schreibe", "Einmal"], ["klicke", "Send"], ["klicke", "Send"]] });
    assert.equal(gesendet.length, 1);
  });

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

  test("Nach dem Dank und „Back“ ist das Feld für das nächste Feedback leer", async () => {
    const { text, meldung } = await spiele({ schritte: [["klicke", "Send feedback"], ["schreibe", "Erstes"], ["klicke", "Send"], ["klicke", "Back"], ["klicke", "Send feedback"]] });
    assert.deepEqual({ text, meldung }, { text: "", meldung: "" });
  });

  test("Während Hermes telefoniert, steht nur „Cancel call“ da und kein Feedback-Knopf", async () => {
    const { knoepfe } = await spiele({ stand: { ...ANRUF, status: "in_progress" } });
    assert.deepEqual(knoepfe, ["Cancel call"]);
  });
});
