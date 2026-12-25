import { t } from "../../lib/i18n.js";

const element = (id) => document.getElementById(id);

const PFLICHT = [
  { id: "name", erfuellt: (eingabe) => eingabe.value.trim() !== "" },
  { id: "email", erfuellt: (eingabe) => eingabe.value !== "" && eingabe.validity.valid },
  { id: "zustimmung", erfuellt: (eingabe) => eingabe.checked },
];

function ersteLuecke() {
  let erste = null;
  for (const { id, erfuellt } of PFLICHT) {
    const eingabe = element(id);
    const fehlt = eingabe.checkVisibility() && !erfuellt(eingabe);
    element(`${id}Fehler`).hidden = !fehlt;
    eingabe.setAttribute("aria-invalid", String(fehlt));
    if (fehlt) erste ??= eingabe;
  }
  return erste;
}

export function melde(id, text) {
  element(id).textContent = text;
  return false;
}

export function bereiteFormularVor({ kontoEmail, zustimmungText, bezahle }) {
  const knopf = element("kaufen");
  element("angaben").hidden = Boolean(kontoEmail);
  element("zustimmungText").textContent = zustimmungText;
  element("kauf").onsubmit = async (ereignis) => {
    ereignis.preventDefault();
    if (knopf.disabled) return;
    melde("zahlungsHinweis", "");
    melde("kaufMeldung", "");
    const luecke = ersteLuecke();
    if (luecke) {
      luecke.focus();
      return;
    }
    knopf.disabled = true;
    let bezahlt = false;
    try {
      bezahlt = await bezahle({
        name: kontoEmail ? null : element("name").value.trim(),
        email: kontoEmail || element("email").value,
      });
    } catch (fehler) {
      console.error("[bezahlen]", fehler);
      melde("kaufMeldung", t("buchen.nichtGeklappt"));
    }
    knopf.disabled = bezahlt;
  };
}
