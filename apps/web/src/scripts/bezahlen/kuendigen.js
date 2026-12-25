import { BILLING_PORTAL_CANCEL_PATH, cancelSubscription, resumeSubscription } from "../../lib/api.js";
import { clearCancelIntent, intentStorage, pendingCancelIntent, rememberCancelIntent } from "../../lib/cancel-intent.js";
import { t } from "../../lib/i18n.js";
import { anmeldeAdresse, gewaehlterTarif, zeichneTarif, zeigeAnsicht } from "./seite.js";
import { standDesAbos, zeigeStand } from "./stand.js";

const element = (id) => document.getElementById(id);

export function verbergeMeldung() {
  element("aboMeldung").hidden = true;
}

function melde(schluessel, { gescheitert = false } = {}) {
  element("aboMeldungText").textContent = t(schluessel);
  element("aboMeldungKontakt").hidden = !gescheitert;
  element("aboMeldung").classList.toggle("fehler", gescheitert);
  element("aboMeldung").hidden = false;
  element("aboMeldung").focus();
}

export function gemerkteAbsicht() {
  const { pending, viaLogin, target } = pendingCancelIntent({ hash: location.hash, storage: intentStorage(), now: Date.now() });
  return { kuendigen: pending && target === BILLING_PORTAL_CANCEL_PATH, nachAnmeldung: viaLogin };
}

export const vergissAbsicht = () => clearCancelIntent(intentStorage());

function oeffneBereich() {
  const bereich = element("aboKuendigung");
  bereich.hidden = false;
  bereich.focus();
  bereich.scrollIntoView({ block: "nearest" });
}

export function zeigeKuendigung({ ansicht, stand, angemeldet }) {
  if (ansicht === "frei") {
    zeichneTarif(null);
    element("kuendigenAnmelden").href = anmeldeAdresse(gewaehlterTarif());
    zeigeAnsicht(angemeldet ? "keinAbo" : "kuendigenAnmelden");
    return;
  }
  zeigeStand({ ansicht, stand });
  if (stand && !stand.subscription.cancelAt) oeffneBereich();
}

const KUENDIGEN = {
  sende: cancelSubscription,
  erreicht: ({ cancelAt }) => Boolean(cancelAt),
  zeige: zeigeKuendigung,
  texte: { erledigt: "buchen.kuendigungGespeichert", gescheitert: "buchen.kuendigungGescheitert", ungewiss: "buchen.kuendigungUngewiss" },
};

const ZURUECKNEHMEN = {
  sende: resumeSubscription,
  erreicht: ({ cancelAt }) => !cancelAt,
  zeige(gefunden) {
    if (gefunden.ansicht !== "frei") return zeigeStand(gefunden);
    if (gefunden.angemeldet) return zeigeKuendigung(gefunden);
    location.assign(anmeldeAdresse(gewaehlterTarif()));
  },
  texte: { erledigt: "buchen.ruecknahmeGespeichert", gescheitert: "buchen.ruecknahmeGescheitert", ungewiss: "buchen.ruecknahmeUngewiss" },
};

async function nimmtServerAn(sende) {
  try {
    await sende();
    return true;
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return false;
  }
}

// Maßgeblich ist der frisch geholte Stand: Auch nach einem Fehler kann der Auftrag bei Stripe angekommen sein.
async function fuehreAus({ sende, erreicht, zeige, texte }, knopf) {
  knopf.disabled = true;
  verbergeMeldung();
  const angenommen = await nimmtServerAn(sende);
  const gefunden = await standDesAbos();
  knopf.disabled = false;
  zeige(gefunden);
  const { ansicht, stand } = gefunden;
  if (stand ? erreicht(stand.subscription) : angenommen) return melde(texte.erledigt);
  if (stand) return melde(texte.gescheitert, { gescheitert: true });
  if (ansicht !== "frei") melde(texte.ungewiss);
}

element("aboKuendigenOeffnen").addEventListener("click", () => {
  verbergeMeldung();
  oeffneBereich();
});
element("jetztKuendigen").addEventListener("click", ({ currentTarget }) => fuehreAus(KUENDIGEN, currentTarget));
element("zuruecknehmen").addEventListener("click", ({ currentTarget }) => fuehreAus(ZURUECKNEHMEN, currentTarget));
element("kuendigenAnmelden").addEventListener("click", () => rememberCancelIntent(intentStorage(), Date.now(), BILLING_PORTAL_CANCEL_PATH));
