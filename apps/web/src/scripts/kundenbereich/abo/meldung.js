import { t } from "../../../lib/i18n.js";

const element = (id) => document.getElementById(id);

export function verbergeMeldung() {
  element("aboMeldung").hidden = true;
}

export function melde(schluessel, { gescheitert = false, kontakt = gescheitert } = {}) {
  element("aboMeldungText").textContent = t(schluessel);
  element("aboMeldungKontakt").hidden = !kontakt;
  element("aboMeldung").classList.toggle("fehler", gescheitert);
  element("aboMeldung").hidden = false;
  element("aboMeldung").focus();
}
