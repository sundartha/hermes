import {
  AUTH_STATE,
  ApiError,
  HTTP_UNAUTHORIZED,
  agentInfo,
  changeAccountEmail,
  fetchBillingStatus,
  loadAuthState,
  numberPollDelayMs,
  pollDelayMs,
  shownNumber,
  startCheckoutSession,
} from "../../lib/api.js";
import { fuelleText, t } from "../../lib/i18n.js";
import { PLAN_CATALOG } from "../../lib/plans.js";
import { nummernstand } from "../gestaltung/nummernstand.js";
import { copyButton } from "../kundenbereich/kopierknopf.js";
import { fuehrtVomKaufWeg } from "./hindernisse.js";
import { gewaehlterTarif, zeigeAnsicht } from "./seite.js";

const ABLEHNUNGEN = Object.freeze({
  account_exists: "nummer.kontoDa",
  email_confirmed: "nummer.bestaetigt",
  email_invalid: "nummer.mailFehlt",
});

const element = (id) => document.getElementById(id);
const wartetAufRueckkehr = new URLSearchParams(location.search).get("sub") === "pending";
const kopie = copyButton({ button: element("nrKopie"), hint: element("nrKopiert"), shown: element("nrNummer"), done: "konto.inAblage", marked: "konto.markiert" });

let daten = null;
let naechsteAbfrage = null;
let lauf = 0;
let abfragen = 0;
let wartet = false;

function schreibe(id, text) {
  if (element(id).textContent !== text) element(id).textContent = text;
}

function zeichneNummer(nummer) {
  element("nrSchild").hidden = !nummer;
  if (!nummer) return;
  schreibe("nrNummer", shownNumber(nummer));
  kopie.offer(nummer);
}

function zeichne() {
  const { number: nummer } = agentInfo(daten);
  const tarif = PLAN_CATALOG.find((plan) => plan.slug === daten.subscription?.planSlug);
  element("nrGebucht").hidden = !tarif;
  if (tarif) fuelleText(element("nrGebucht"), "nummer.gebucht", { tarif: tarif.name });
  fuelleText(element("nrTitel"), nummer ? "nummer.titel" : "nummer.titelOhne", {});
  zeichneNummer(nummer);
  const zahlungOffen = daten.subscription?.zustand === "zahlung_offen";
  element("nrDann").hidden = !nummer && !zahlungOffen;
  fuelleText(element("nrDann"), zahlungOffen ? "konto.niemandZahlung" : "nummer.dann", {});
  const stand = nummer ? { text: "", kontakt: false } : nummernstand(daten);
  schreibe("nrStand", stand.text);
  element("nrKontakt").hidden = !stand.kontakt;
  element("nrKonto").hidden = !daten.accountEmail;
  schreibe("nrMail", daten.accountEmail ?? "");
  element("nrAendern").hidden = !daten.emailBerichtigbar || !element("nrForm").hidden;
  zeigeAnsicht("nummer");
}

function frageSpaeterNach(wartezeit = pollDelayMs(abfragen + 1)) {
  clearTimeout(naechsteAbfrage);
  lauf += 1;
  if (wartezeit === null) return;
  wartet = true;
  naechsteAbfrage = setTimeout(() => {
    abfragen += 1;
    lade();
  }, wartezeit);
}

const istBezahlt = ({ state, data }) => state === AUTH_STATE.AUTHENTICATED && data.subscription?.zustand === "aktiv";

function zeigeAbgemeldet() {
  zeigeAnsicht("anmelden");
  frageSpaeterNach();
}

async function zeigeZahlungsstand() {
  try {
    await fetchBillingStatus();
    zeigeAnsicht("laeuft");
  } catch (fehler) {
    if (fehler instanceof ApiError && fehler.status === HTTP_UNAUTHORIZED) {
      return wartet ? zeigeAbgemeldet() : zeigeAnsicht("bezahlt");
    }
    if (!wartet) return zeigeAnsicht("fehler");
  }
  frageSpaeterNach();
}

const OHNE_NUMMER = Object.freeze({
  [AUTH_STATE.ANONYMOUS]: "anmelden",
  [AUTH_STATE.PENDING]: "nichtFrei",
  [AUTH_STATE.ERROR]: "fehler",
});

async function lade() {
  const meinLauf = lauf;
  const ergebnis = await loadAuthState();
  if (meinLauf !== lauf) return;
  const ausgefallen = ergebnis.state === AUTH_STATE.ERROR;
  if (wartet && ausgefallen) return frageSpaeterNach();
  if (wartet && ergebnis.state === AUTH_STATE.ANONYMOUS) return zeigeAbgemeldet();
  if (wartetAufRueckkehr && !ausgefallen && !istBezahlt(ergebnis)) return zeigeZahlungsstand();
  daten = ergebnis.data;
  if (!daten) return zeigeAnsicht(OHNE_NUMMER[ergebnis.state]);
  zeichne();
  frageSpaeterNach(numberPollDelayMs(daten, abfragen + 1));
}

function oeffneFormular(offen) {
  element("nrForm").hidden = !offen;
  element("nrAendern").hidden = offen;
  schreibe("nrFehler", "");
}

async function speichere(email) {
  try {
    const gespeichert = await changeAccountEmail(email);
    daten = { ...daten, accountEmail: gespeichert.email };
    oeffneFormular(false);
    zeichne();
    frageSpaeterNach(numberPollDelayMs(daten, abfragen + 1));
    element("nrAendern").focus();
  } catch (fehler) {
    console.error("[nummer]", fehler);
    schreibe("nrFehler", t(ABLEHNUNGEN[fehler.code] ?? "nummer.nichtGeklappt"));
  }
}

element("nrAendern").addEventListener("click", () => {
  oeffneFormular(true);
  element("nrEingabe").value = daten.accountEmail;
  element("nrEingabe").select();
});

element("nrForm").addEventListener("submit", async (ereignis) => {
  ereignis.preventDefault();
  const eingabe = element("nrEingabe");
  const knopf = element("nrSpeichern");
  if (knopf.disabled) return;
  schreibe("nrFehler", "");
  if (!eingabe.value || !eingabe.validity.valid) {
    schreibe("nrFehler", t("nummer.mailFehlt"));
    eingabe.focus();
    return;
  }
  knopf.disabled = true;
  await speichere(eingabe.value);
  knopf.disabled = false;
});

const zeigeNochNicht = () => {
  element("nrNochNicht").hidden = false;
};

element("nrPruefen").addEventListener("click", async () => {
  const knopf = element("nrPruefen");
  knopf.disabled = true;
  element("nrNochNicht").hidden = true;
  try {
    await startCheckoutSession(gewaehlterTarif().slug);
  } catch (fehler) {
    if (fehler.code === "already_paid") return fuehrtVomKaufWeg(fehler);
    console.error("[nummer]", fehler);
  }
  zeigeNochNicht();
  knopf.disabled = false;
});

element("nrErneut").addEventListener("click", () => {
  zeigeAnsicht("laden");
  lade();
});

lade();
