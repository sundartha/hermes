import { fuelleText, t } from "../../lib/i18n.js";

const element = (id) => document.getElementById(id);

const PFLICHT = [
  { id: "name", nurOhneKonto: true, erfuellt: (eingabe) => eingabe.value.trim() !== "" },
  { id: "email", nurOhneKonto: true, erfuellt: (eingabe) => eingabe.value !== "" && eingabe.validity.valid },
  { id: "zustimmung", erfuellt: (eingabe) => eingabe.checked },
];

export function markiere(id, fehlt) {
  element(`${id}Fehler`).hidden = !fehlt;
  element(id).setAttribute("aria-invalid", String(fehlt));
}

let kontoDerBestellung = null;

export const bestellungLaeuftAuf = () => kontoDerBestellung;

const fehlt = ({ id, nurOhneKonto, erfuellt }) => !(kontoDerBestellung && nurOhneKonto) && !erfuellt(element(id));

function ersteLuecke() {
  for (const angabe of PFLICHT) markiere(angabe.id, fehlt(angabe));
  const erste = PFLICHT.find(fehlt);
  return erste ? element(erste.id) : null;
}

let fokussiereApplePayKnopf = () => {};

function gibApplePayNurVollstaendigFrei() {
  const pruefung = element("applePayPruefung");
  const unvollstaendig = PFLICHT.some(fehlt);
  const fokusGingeVerloren = !unvollstaendig && document.activeElement === pruefung;
  element("applePayKnopf").inert = unvollstaendig;
  pruefung.hidden = !unvollstaendig;
  if (fokusGingeVerloren) fokussiereApplePayKnopf();
}

export function melde(id, text) {
  element(id).textContent = text;
  return false;
}

export function setzeZustimmung(text) {
  if (element("zustimmungText").textContent === text) return;
  element("zustimmung").checked = false;
  element("zustimmungText").textContent = text;
  gibApplePayNurVollstaendigFrei();
}

const laeuft = { kauf: false, abmelden: false, kontopruefung: false };

export const kaufLaeuft = () => laeuft.kauf;

export const istGesperrt = () => Object.values(laeuft).includes(true);

export function sperre(vorgang, an) {
  laeuft[vorgang] = an;
  const gesperrt = istGesperrt();
  for (const id of ["kaufen", "gutschein", "anderesKonto"]) element(id).disabled = gesperrt;
  element("applePay").inert = gesperrt;
}

function setzeKonto(email, aboBeendet) {
  if (email !== kontoDerBestellung) element("zustimmung").checked = false;
  kontoDerBestellung = email;
  element("neukunde").hidden = Boolean(email);
  element("konto").hidden = !email;
  fuelleText(element("kontoName"), "buchen.angemeldetAls", { email: email ?? "" });
  element("aboBeendet").hidden = !aboBeendet;
  element("angaben").hidden = Boolean(email);
  gibApplePayNurVollstaendigFrei();
}

function raeumeMeldungenAb() {
  melde("zahlungsHinweis", "");
  melde("kaufMeldung", "");
  element("kontoHindernis").hidden = true;
}

export function bereiteFormularVor({ kontoEmail, aboBeendet, zustimmungText, bezahle, nachKaufversuch, fokussiereApplePay }) {
  fokussiereApplePayKnopf = fokussiereApplePay;
  sperre("kauf", false);
  raeumeMeldungenAb();
  setzeKonto(kontoEmail, aboBeendet);
  setzeZustimmung(zustimmungText);
  element("email").oninput = () => {
    element("kontoHindernis").hidden = true;
  };
  const formular = element("kauf");
  const pruefeAngaben = () => {
    if (istGesperrt()) return false;
    raeumeMeldungenAb();
    melde("abmeldenMeldung", "");
    element("zahlungGescheitert").hidden = true;
    const luecke = ersteLuecke();
    luecke?.focus();
    return !luecke;
  };
  const beginne = () => {
    if (!pruefeAngaben()) return null;
    sperre("kauf", true);
    return {
      name: kontoEmail ? null : element("name").value.trim(),
      email: kontoEmail || element("email").value,
    };
  };
  const beende = ({ bezahlt = false, fehler = null }) => {
    if (fehler) console.error("[bezahlen]", fehler);
    if (formular.onsubmit !== absenden) return;
    if (fehler) melde("kaufMeldung", t("buchen.nichtGeklappt"));
    sperre("kauf", bezahlt);
    nachKaufversuch();
  };
  const fuehreAus = async (zahlung) => {
    try {
      beende({ bezahlt: await zahlung() });
    } catch (fehler) {
      beende({ fehler });
    }
  };
  const absenden = async (ereignis) => {
    ereignis.preventDefault();
    const angaben = beginne();
    if (angaben) await fuehreAus(() => bezahle(angaben));
  };
  formular.onsubmit = absenden;
  formular.oninput = gibApplePayNurVollstaendigFrei;
  formular.onchange = gibApplePayNurVollstaendigFrei;
  const pruefung = element("applePayPruefung");
  pruefung.onclick = () => {
    pruefung.focus();
    if (pruefeAngaben()) gibApplePayNurVollstaendigFrei();
  };
  return { beginne, fuehreAus };
}
