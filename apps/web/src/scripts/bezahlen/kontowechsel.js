import { logout } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { LOGIN_URL } from "../../lib/routes.js";
import { melde, sperre } from "./kaufformular.js";

async function wechsleKonto() {
  melde("abmeldenMeldung", "");
  sperre("abmelden", true);
  try {
    location.replace((await logout()) || LOGIN_URL);
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    sperre("abmelden", false);
    melde("abmeldenMeldung", t("konto.abmeldenFehler"));
  }
}

export function vergissKontowechsel() {
  melde("abmeldenMeldung", "");
  sperre("abmelden", false);
}

export function bereiteKontowechselVor() {
  document.getElementById("anderesKonto").addEventListener("click", wechsleKonto);
}
