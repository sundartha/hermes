import { logout } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { LOGIN_URL } from "../../lib/routes.js";
import { melde, sperre } from "./kaufformular.js";
import { auswahlMit, gewaehlterGutschein } from "./seite.js";

let gutscheinFuerNeuesKonto = null;

export function nimmGutscheinMit(code) {
  gutscheinFuerNeuesKonto = code;
}

async function wechsleKonto() {
  melde("abmeldenMeldung", "");
  sperre("abmelden", true);
  try {
    location.replace((await logout(auswahlMit(gutscheinFuerNeuesKonto))) || LOGIN_URL);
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
  nimmGutscheinMit(gewaehlterGutschein());
  document.getElementById("anderesKonto").addEventListener("click", wechsleKonto);
}
