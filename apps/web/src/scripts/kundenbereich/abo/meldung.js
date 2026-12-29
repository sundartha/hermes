import { t } from "../../../lib/i18n.js";
import { fill } from "../../../lib/subscribe.js";

const element = (id) => document.getElementById(id);

export function verbergeMeldung() {
  element("aboMeldung").hidden = true;
}

export function melde(schluessel, { gescheitert = false, kontakt = gescheitert, werte = {} } = {}) {
  element("aboMeldungText").textContent = fill(t(schluessel), werte);
  element("aboMeldungKontakt").hidden = !kontakt;
  element("aboMeldung").classList.toggle("fehler", gescheitert);
  element("aboMeldung").hidden = false;
  element("aboMeldung").focus();
}
