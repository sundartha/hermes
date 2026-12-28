import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { gestalteKundenmail } from "../../src/billing/eingang.ts";
import { bilder, eingebundeneSchriften, elementeMitStil, liesHtml, ohneAnfuehrung, sichtbareZeilen, stilAngaben, zellen } from "../helpers/mail-html.js";

const HARMLOS = "Harmlos";
const EINGABE = `<img src=x> &amp; & " ' Ende`;
const ZIEL_HARMLOS = "https://sundartha.com/app";
const ZIEL_EINGABE = `https://sundartha.com/E-Mail?a="1"&b='2'&amp;c=<img src=x>`;
const KUNDENADRESSE = "E-Mail@kunde.example";
const LANGE_ADRESSE = "maximilian.mustermann@beispielunternehmen.de";
const WIRKSAMER_UMBRUCH = ["word-break:break-word", "overflow-wrap:anywhere"];
const BUESTEN = ["alexander", "aphrodite", "caesar", "marcus", "napoleon", "socrates"];
const BILDER_ADRESSE = "https://sundartha.com/mail/";
const BILDER_ORDNER = new URL("../../apps/web/public/mail/", import.meta.url);
const SCHRIFTEN = ["Instrument Serif", "Space Grotesk"];
const GROESSE_ZEILENHOEHE_FAMILIEN = /\d\S*\/\S+\s+(.+)$/;
const SCHRIFTEN_ADRESSE = "https://sundartha.com/assets/fonts/";
const SCHRIFTEN_ORDNER = new URL("../../apps/web/public/assets/fonts/", import.meta.url);

const mail = (abweichend = {}) =>
  gestalteKundenmail({
    sprache: "de",
    betreff: "Betreff",
    vorschau: "Vorschau",
    titel: "Überschrift.",
    bueste: "marcus",
    inhalt: [{ art: "absatz", text: "Hallo," }],
    ...abweichend,
  });

const STELLEN = {
  Betreff: (text) => ({ betreff: text }),
  Vorschau: (text) => ({ vorschau: text }),
  Überschrift: (text) => ({ titel: text }),
  "Name auf dem Schild": (text) => ({ schild: [text, "Satz"] }),
  "Satz auf dem Schild": (text) => ({ schild: ["NAME", text] }),
  Absatz: (text) => ({ inhalt: [{ art: "absatz", text }] }),
  "Name einer Angabe": (text) => ({ inhalt: [{ art: "daten", zeilen: [[text, "Wert"]] }] }),
  "Wert einer Angabe": (text) => ({ inhalt: [{ art: "daten", zeilen: [["Name", text]] }] }),
  "Beschriftung des Knopfs": (text) => ({ inhalt: [{ art: "knopf", text, ziel: ZIEL_HARMLOS }] }),
  Zwischenüberschrift: (text) => ({ inhalt: [{ art: "ueberschrift", text }] }),
  "Überschrift eines Abschnitts": (text) => ({ inhalt: [{ art: "abschnitt", heading: text, text: "Text" }] }),
  "Text eines Abschnitts": (text) => ({ inhalt: [{ art: "abschnitt", heading: "Überschrift", text }] }),
};

for (const [stelle, einsetzen] of Object.entries(STELLEN)) {
  test(`Kundenmail: HTML-Zeichen in „${stelle}“ stehen als lesbarer Text in der Mail und fügen kein Element hinzu`, () => {
    const gelesen = liesHtml(mail(einsetzen(EINGABE)));
    assert.ok(gelesen.zeilen.includes(EINGABE), `„${EINGABE}“ steht so in der Mail: ${JSON.stringify(gelesen.zeilen)}`);
    assert.deepEqual(gelesen.elemente, liesHtml(mail(einsetzen(HARMLOS))).elemente);
  });
}

test("Kundenmail: HTML-Zeichen im Ziel des Knopfs bleiben Teil der Adresse, und die Adresse kommt Zeichen für Zeichen an", () => {
  const mitZiel = (ziel) => liesHtml(mail({ inhalt: [{ art: "knopf", text: "Weiter", ziel }] }));
  const { links, elemente } = mitZiel(ZIEL_EINGABE);
  const knoepfe = links.filter(({ beschriftung }) => beschriftung === "Weiter");
  assert.deepEqual(knoepfe.map(({ ziel }) => ziel), [ZIEL_EINGABE]);
  assert.deepEqual(elemente, mitZiel(ZIEL_HARMLOS).elemente);
});

test("Kundenmail: die Textfassung zeigt Eingaben unverändert, ohne HTML-Maskierung", () => {
  const { text } = mail(STELLEN.Absatz(EINGABE));
  assert.ok(text.includes(`\n${EINGABE}\n`), text);
});

test("Kundenmail: der Wert einer Angabe kommt Zeichen für Zeichen an, auch eine Adresse mit „E-Mail“ und normalem Bindestrich", () => {
  const { zeilen } = liesHtml(mail(STELLEN["Wert einer Angabe"](KUNDENADRESSE)));
  assert.ok(zeilen.includes(KUNDENADRESSE), `„${KUNDENADRESSE}“ steht verändert in der Mail: ${JSON.stringify(zeilen)}`);
});

test("Kundenmail: ein langer Wert ohne Leerzeichen bricht in der Tabelle um, damit die Mail nicht breiter als das Handy wird", () => {
  const [zelle] = zellen(mail(STELLEN["Wert einer Angabe"](LANGE_ADRESSE))).filter(({ text }) => text === LANGE_ADRESSE);
  assert.ok(zelle, "Testaufbau: der Wert steht in einer eigenen Tabellenzelle");
  const regeln = stilAngaben(zelle.stil).map((angabe) => angabe.join(":"));
  assert.ok(
    regeln.some((regel) => WIRKSAMER_UMBRUCH.includes(regel)),
    `die Zelle braucht inline ${WIRKSAMER_UMBRUCH.join(" oder ")} (overflow-wrap:break-word wirkt in dieser Tabelle nicht): style="${zelle.stil}"`,
  );
});

test("Kundenmail ohne Schild: unter der Überschrift folgt gleich der Inhalt, und der Kasten des Schilds fehlt ganz", () => {
  const ohne = mail();
  const zeilen = sichtbareZeilen(ohne);
  const ab = zeilen.indexOf("Überschrift.");
  assert.deepEqual(zeilen.slice(ab, ab + 2), ["Überschrift.", "Hallo,"]);
  const kaesten = (html) => liesHtml(html).elemente.filter((element) => element === "<td").length;
  assert.equal(kaesten(mail({ schild: ["NAME", "Satz"] })) - kaesten(ohne), 1, "ohne Schild gibt es genau einen Kasten weniger");
});

for (const bueste of BUESTEN) {
  test(`Kundenmail mit der Büste ${bueste}: das Bild dieser Büste ist eingebunden und liegt auf der Website`, () => {
    const adressen = bilder(mail({ bueste })).map(({ adresse }) => adresse);
    assert.deepEqual(adressen.filter((adresse) => adresse.includes("bueste-")), [`${BILDER_ADRESSE}bueste-${bueste}.png`]);
    assert.ok(existsSync(new URL(`bueste-${bueste}.png`, BILDER_ORDNER)));
  });
}

test("Kundenmail: die Schriften der Marke sind eingebunden, und ihre Dateien liegen auf der Website", () => {
  const schriften = eingebundeneSchriften(mail());
  assert.deepEqual(schriften.map(({ familie }) => familie).sort(), SCHRIFTEN);
  for (const { familie, adresse } of schriften) {
    assert.ok(adresse.startsWith(SCHRIFTEN_ADRESSE), `„${familie}“ wird nicht von der Website geladen: „${adresse}“`);
    const datei = adresse.slice(SCHRIFTEN_ADRESSE.length);
    assert.ok(datei && existsSync(new URL(datei, SCHRIFTEN_ORDNER)), `die Datei zu „${familie}“ fehlt auf der Website: „${adresse}“`);
  }
});

test("Kundenmail: jede Schriftangabe nennt eine Schrift der Marke und eine allgemeine Ersatzschrift, sonst verwirft das Mailprogramm auch Größe und Stärke", () => {
  const gestaltet = mail({
    schild: ["NAME", "Satz"],
    inhalt: [
      { art: "absatz", text: "Absatz" },
      { art: "daten", zeilen: [["Tarif", "Basis"], ["Preis", "10 Euro"]] },
      { art: "knopf", text: "Weiter", ziel: ZIEL_HARMLOS },
      { art: "ueberschrift", text: "Zwischenüberschrift" },
      { art: "abschnitt", heading: "Abschnitt", text: "Text" },
    ],
  });
  const angaben = elementeMitStil(gestaltet).filter(({ stil }) => "font" in stil);
  assert.ok(angaben.length > 0, "die Mail enthält keine Schriftangabe");
  for (const { element, stil } of angaben) {
    const [, liste = ""] = GROESSE_ZEILENHOEHE_FAMILIEN.exec(stil.font) ?? [];
    const familien = liste.split(",").map(ohneAnfuehrung);
    assert.ok(SCHRIFTEN.includes(familien[0]), `keine Schrift der Marke nach Größe und Zeilenhöhe: ${element}`);
    assert.ok(["serif", "sans-serif"].includes(familien.at(-1)), `keine allgemeine Ersatzschrift am Ende: ${element}`);
  }
});

test("Kundenmail auf einem Gerät mit dunkler Darstellung: die Mail meldet dem Mailprogramm nur die helle Fassung und bringt keine dunklen Farben mit", () => {
  const { html } = mail();
  assert.equal(/<meta name="color-scheme" content="([^"]*)">/.exec(html)?.[1], "light only");
  assert.equal(/:root\{color-scheme:([^;}]*)/.exec(html)?.[1], "light only");
  assert.doesNotMatch(html, /prefers-color-scheme/);
});

test("Kundenmail: in der Tabelle der Angaben steht über jeder Zeile genau eine Linie und unter der letzten noch eine", () => {
  const zeilen = [["Tarif", "Basis"], ["Preis", "10 Euro"], ["Beginn", "Heute"]];
  const elemente = elementeMitStil(mail({ inhalt: [{ art: "daten", zeilen }] }));
  const hatLinie = (wert) => wert !== undefined && !/^(?:0|none)/.test(wert);
  const gelesen = zeilen.flat().map((inhalt) => {
    const zellen = elemente.filter(({ text }) => text === inhalt);
    assert.equal(zellen.length, 1, `„${inhalt}“ steht genau einmal in der Mail`);
    const [{ stil }] = zellen;
    return { inhalt, oben: hatLinie(stil["border-top"]), unten: hatLinie(stil["border-bottom"]), schrift: "font" in stil };
  });
  const letzte = zeilen.at(-1);
  assert.deepEqual(gelesen, zeilen.flat().map((inhalt) => ({ inhalt, oben: true, unten: letzte.includes(inhalt), schrift: true })));
});
