import { fuelleText, t } from "../../lib/i18n.js";
import { melde } from "./kaufformular.js";
import { nimmGutscheinMit } from "./kontowechsel.js";
import { gewaehlterGutschein, merkeGutschein } from "./seite.js";

const FRIST_MS = 10_000;
const CODE_GILT_NICHT = ["invalidCode", "promotionCodeAmountInsufficient"];
const NICHT_EINGELOEST = {
  giltNicht: "buchen.gutscheinGiltNicht",
  gescheitert: "buchen.gutscheinNichtGeprueft",
  beendet: "buchen.gutscheinNichtGeprueft",
  keineAntwort: "buchen.gutscheinNichtGeprueft",
};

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
    uhr = setTimeout(laeuftAb, FRIST_MS, "keineAntwort");
  });
  try {
    return await Promise.race([anfrage, frist]);
  } finally {
    clearTimeout(uhr);
  }
}

async function sendeAnStripe(anfrage) {
  try {
    const antwort = await anfrage();
    if (antwort.type === "success") return "geklappt";
    return CODE_GILT_NICHT.includes(antwort.error.code) ? "giltNicht" : "gescheitert";
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return "gescheitert";
  }
}

async function istNachNeuladenBeendet(actions) {
  try {
    await actions.runServerUpdate(async () => {});
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
  }
  return actions.getSession().status.type === "expired";
}

async function frageStripe(actions, anfrage) {
  const ergebnis = await sendeAnStripe(anfrage);
  return ergebnis === "gescheitert" && (await istNachNeuladenBeendet(actions)) ? "beendet" : ergebnis;
}

function meldeGutschein(text, { codeFalsch = false } = {}) {
  melde("gutscheinMeldung", text);
  element("gutscheinCode").setAttribute("aria-invalid", String(codeFalsch));
}

async function ersetzeKasse(neueKasse) {
  const fokusWarHier = element("gutschein").contains(document.activeElement);
  await neueKasse();
  melde("zahlungsHinweis", t("buchen.mittelNochmal"));
  if (fokusWarHier) fokussiereSichtbarenTeil();
}

async function aendere({ actions, verworfen }, { knopf, anfrage }) {
  meldeGutschein("");
  element(knopf).setAttribute("aria-busy", "true");
  const ergebnis = await mitFrist(frageStripe(actions, anfrage));
  element(knopf).removeAttribute("aria-busy");
  return verworfen() ? null : ergebnis;
}

async function loeseEin(kasse, code, { beimOeffnen }) {
  const ergebnis = await aendere(kasse, { knopf: "gutscheinEinloesen", anfrage: () => kasse.actions.applyPromotionCode(code) });
  if (!ergebnis) return;
  const neueKasseLoestEin = ergebnis === "beendet" && !beimOeffnen;
  if (ergebnis === "geklappt") nimmGutscheinMit(code);
  merkeGutschein(ergebnis === "geklappt" || neueKasseLoestEin ? code : null);
  if (neueKasseLoestEin) {
    await ersetzeKasse(kasse.neueKasse);
    return;
  }
  if (ergebnis === "keineAntwort") await (beimOeffnen ? kasse.neueKasse() : ersetzeKasse(kasse.neueKasse));
  const meldung = NICHT_EINGELOEST[ergebnis];
  if (meldung) meldeGutschein(t(meldung), { codeFalsch: ergebnis === "giltNicht" });
}

async function loeseAusDerAdresseEin(kasse) {
  const code = gewaehlterGutschein();
  if (!code) return;
  element("gutscheinCode").value = code;
  zeigeTeil("gutscheinEingabe");
  await loeseEin(kasse, code, { beimOeffnen: true });
}

async function entferne(kasse) {
  const ergebnis = await aendere(kasse, { knopf: "gutscheinEntfernen", anfrage: () => kasse.actions.removePromotionCode() });
  if (!ergebnis) return;
  if (ergebnis === "gescheitert") {
    meldeGutschein(t("buchen.gutscheinNichtEntfernt"));
    return;
  }
  nimmGutscheinMit(null);
  merkeGutschein(null);
  if (ergebnis !== "geklappt") await ersetzeKasse(kasse.neueKasse);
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
    if (code) starte(() => loeseEin(kasse, code, { beimOeffnen: false }));
  };
  element("gutscheinEntfernen").onclick = () => starte(() => entferne(kasse));
  return { fertig: () => laufend, loeseAusDerAdresseEin: () => loeseAusDerAdresseEin(kasse) };
}
