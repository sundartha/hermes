import { fuelleText, t } from "../../lib/i18n.js";
import { melde } from "./kaufformular.js";

const FRIST_MS = 10_000;
const KEINE_ANTWORT = Symbol("Stripe antwortet nicht");
const CODE_GILT_NICHT = ["invalidCode", "promotionCodeAmountInsufficient"];

const element = (id) => document.getElementById(id);

const FOKUS_IM_TEIL = { gutscheinOeffnen: "gutscheinOeffnen", gutscheinEingabe: "gutscheinCode", gutscheinEntfernen: "gutscheinEntfernen" };
const TEILE = Object.keys(FOKUS_IM_TEIL);

const fokussiereSichtbarenTeil = () => element(FOKUS_IM_TEIL[TEILE.find((id) => !element(id).hidden)]).focus();

function zeigeTeil(sichtbar) {
  const fokusVerschwindet = TEILE.some((id) => id !== sichtbar && element(id).contains(document.activeElement));
  for (const id of TEILE) element(id).hidden = id !== sichtbar;
  if (fokusVerschwindet) fokussiereSichtbarenTeil();
}

export function zeigeGutschein({ discountAmounts }) {
  const code = discountAmounts?.find(({ promotionCode }) => promotionCode)?.promotionCode;
  if (code) {
    fuelleText(element("gutscheinStand"), "buchen.gutscheinEingeloest", { code });
    element("gutscheinCode").value = "";
    zeigeTeil("gutscheinEntfernen");
    return;
  }
  element("gutscheinStand").textContent = "";
  const warEingeloest = !element("gutscheinEntfernen").hidden;
  if (warEingeloest) zeigeTeil("gutscheinOeffnen");
}

async function mitFrist(anfrage) {
  let uhr = null;
  const frist = new Promise((laeuftAb) => {
    uhr = setTimeout(laeuftAb, FRIST_MS, KEINE_ANTWORT);
  });
  try {
    return await Promise.race([anfrage, frist]);
  } finally {
    clearTimeout(uhr);
  }
}

async function frageStripe(anfrage) {
  try {
    const antwort = await mitFrist(anfrage());
    if (antwort === KEINE_ANTWORT) return "keineAntwort";
    if (antwort.type === "success") return "geklappt";
    return CODE_GILT_NICHT.includes(antwort.error.code) ? "giltNicht" : "gescheitert";
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return "gescheitert";
  }
}

function meldeGutschein(text, { codeFalsch = false } = {}) {
  melde("gutscheinMeldung", text);
  element("gutscheinCode").setAttribute("aria-invalid", String(codeFalsch));
}

async function ersetzeKasseGegenSpaeteAntwort(neueKasse) {
  const fokusWarHier = element("gutschein").contains(document.activeElement);
  await neueKasse();
  melde("zahlungsHinweis", t("buchen.mittelNochmal"));
  if (fokusWarHier) fokussiereSichtbarenTeil();
}

async function aendere({ verworfen, neueKasse }, { knopf, anfrage }) {
  meldeGutschein("");
  element(knopf).setAttribute("aria-busy", "true");
  const ergebnis = await frageStripe(anfrage);
  element(knopf).removeAttribute("aria-busy");
  if (verworfen()) return null;
  if (ergebnis === "keineAntwort") await ersetzeKasseGegenSpaeteAntwort(neueKasse);
  return ergebnis;
}

async function loeseEin(kasse, code) {
  const ergebnis = await aendere(kasse, { knopf: "gutscheinEinloesen", anfrage: () => kasse.actions.applyPromotionCode(code) });
  if (ergebnis === "giltNicht") meldeGutschein(t("buchen.gutscheinGiltNicht"), { codeFalsch: true });
  if (ergebnis === "gescheitert" || ergebnis === "keineAntwort") meldeGutschein(t("buchen.gutscheinNichtGeprueft"));
}

async function entferne(kasse) {
  const ergebnis = await aendere(kasse, { knopf: "gutscheinEntfernen", anfrage: () => kasse.actions.removePromotionCode() });
  if (ergebnis === "gescheitert") meldeGutschein(t("buchen.gutscheinNichtEntfernt"));
}

export function bereiteGutscheinVor(kasse) {
  let laufend = null;
  const starte = async (aenderung) => {
    if (laufend) return;
    laufend = aenderung();
    await laufend;
    laufend = null;
  };
  element("gutscheinOeffnen").onclick = () => {
    zeigeTeil("gutscheinEingabe");
    element("gutscheinCode").focus();
  };
  element("gutscheinFormular").onsubmit = (ereignis) => {
    ereignis.preventDefault();
    const code = element("gutscheinCode").value.trim();
    if (code) starte(() => loeseEin(kasse, code));
  };
  element("gutscheinEntfernen").onclick = () => starte(() => entferne(kasse));
  return { fertig: () => laufend };
}
