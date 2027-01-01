import assert from "node:assert/strict";
import { test } from "node:test";
import { silbenTrennbar } from "../src/lib/silben.js";

const WEICHE_TRENNSTELLE = "\u00AD";
const sichtbar = (text) => text.replaceAll(WEICHE_TRENNSTELLE, "·");

const WOERTER = [
  { text: "Datenschutzniveau", lang: "de", getrennt: "Da·ten·schutz·ni·veau", weil: "ein langes Wort trennt an seinen Silben" },
  { text: "aufbewahren", lang: "de", getrennt: "auf·be·wah·ren", weil: "ein langes Wort trennt an seinen Silben" },
  { text: "Cookie-Entscheidungen", lang: "de", getrennt: "Coo·kie-Ent·schei·dun·gen", weil: "beide Teile eines Worts mit Bindestrich trennen an ihren Silben" },
  { text: "withdrawal", lang: "en", getrennt: "with·drawal", weil: "im Englischen kommen mindestens drei Buchstaben in die nächste Zeile" },
  { text: "Kavalleriestraße", lang: "en", getrennt: "Ka·val·le·rie·stra·ße", weil: "ein deutsches Wort trennt auch im englischen Text deutsch" },
  { text: "eine", lang: "de", getrennt: "eine", weil: "ein Wort unter fünf Buchstaben bleibt ganz" },
  { text: "DSGVO", lang: "de", getrennt: "DSGVO", weil: "eine Abkürzung bleibt ganz" },
  { text: "TDDDG", lang: "de", getrennt: "TDDDG", weil: "eine Abkürzung bleibt ganz" },
  { text: "GDPR", lang: "en", getrennt: "GDPR", weil: "eine Abkürzung bleibt ganz" },
  { text: "ChatGPT", lang: "en", getrennt: "ChatGPT", weil: "ein Name mit Abkürzung bleibt ganz" },
  { text: "WorkOS", lang: "en", getrennt: "WorkOS", weil: "ein Name mit Abkürzung bleibt ganz" },
  { text: "sundartha.com", lang: "de", getrennt: "sundartha.com", weil: "ein Trennstrich sähe aus wie ein Teil der Adresse" },
  { text: "www.ldi.nrw.de.", lang: "de", getrennt: "www.ldi.nrw.de.", weil: "ein Trennstrich sähe aus wie ein Teil der Adresse, auch am Satzende" },
  { text: "„hermes.consent“", lang: "de", getrennt: "„hermes.consent“", weil: "ein Trennstrich sähe aus wie ein Teil des technischen Namens" },
  { text: "Daten aufbewahren, DSGVO\u00a0da.", lang: "de", getrennt: "Da·ten auf·be·wah·ren, DSGVO\u00a0da.", weil: "im Satz bleiben Abstände, Satzzeichen und Abkürzung, wie sie sind" },
];

for (const { text, lang, getrennt, weil } of WOERTER) {
  test(`Rechtstext auf „${lang}“, „${text}“: ${weil}`, () => {
    assert.equal(sichtbar(silbenTrennbar(text, lang)), getrennt);
  });
}
