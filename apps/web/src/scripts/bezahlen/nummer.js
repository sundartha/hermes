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
import { ziehtUm } from "../umzug.js";
import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";
import { copyButton } from "../kundenbereich/kopierknopf.js";
import { fuehrtVomKaufWeg } from "./hindernisse.js";
import { gewaehlterTarif, zeigeAnsicht } from "./seite.js";

const ABLEHNUNGEN = Object.freeze({
  account_exists: "nummer.kontoDa",
  email_confirmed: "nummer.bestaetigt",
  email_invalid: "nummer.mailFehlt",
});

const RECHECK_MIN_MS = 30_000;

const element = (id) => document.getElementById(id);
const kopie = copyButton({ button: element("nrKopie"), hint: element("nrKopiert"), shown: element("nrNummer"), done: "konto.inAblage", marked: "konto.markiert" });

let daten = null;
let naechsteAbfrage = null;
let lauf = 0;
let abfragen = 0;
let wartetAufZahlung = new URLSearchParams(location.search).get("sub") === "pending";
let warAngemeldet = false;
let hatStand = false;
let inOrdnungUm = 0;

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
  zeigeStand("nummer");
}

function ueberhole() {
  clearTimeout(naechsteAbfrage);
  lauf += 1;
  return lauf;
}

function frageSpaeterNach(wartezeit = pollDelayMs(abfragen + 1)) {
  ueberhole();
  if (wartezeit === null) return;
  naechsteAbfrage = setTimeout(() => {
    abfragen += 1;
    lade();
  }, wartezeit);
}

const istAbgemeldet = (fehler) => fehler instanceof ApiError && fehler.status === HTTP_UNAUTHORIZED;
const istBezahlt = ({ state, data }) => state === AUTH_STATE.AUTHENTICATED && data.subscription?.zustand === "aktiv";

function zeigeStand(ansicht) {
  hatStand = true;
  zeigeAnsicht(ansicht);
}

function zeigeAbgemeldet() {
  zeigeStand("anmelden");
  frageSpaeterNach();
}

function behalteStand() {
  if (!hatStand) return zeigeAnsicht("fehler");
  frageSpaeterNach();
}

async function zeigeZahlungsstand(meinLauf) {
  const { zahlung, fehler } = await fetchBillingStatus().then(
    (antwort) => ({ zahlung: antwort }),
    (grund) => ({ fehler: grund }),
  );
  if (meinLauf !== lauf) return;
  if (istAbgemeldet(fehler)) return warAngemeldet ? zeigeAbgemeldet() : zeigeStand("bezahlt");
  if (fehler) return behalteStand();
  warAngemeldet = true;
  zeigeStand(zahlung.zustand === "beendet" ? "beendet" : "laeuft");
  frageSpaeterNach();
}

const OHNE_NUMMER = Object.freeze({
  [AUTH_STATE.ANONYMOUS]: "anmelden",
  [AUTH_STATE.PENDING]: "nichtFrei",
});

async function lade() {
  const meinLauf = ueberhole();
  inOrdnungUm = 0;
  const ergebnis = await loadAuthState();
  if (meinLauf !== lauf) return;
  if (ergebnis.state === AUTH_STATE.ERROR) return behalteStand();
  if (warAngemeldet && ergebnis.state === AUTH_STATE.ANONYMOUS) return zeigeAbgemeldet();
  const bezahlt = istBezahlt(ergebnis);
  if (wartetAufZahlung && !bezahlt) return zeigeZahlungsstand(meinLauf);
  wartetAufZahlung = false;
  daten = ergebnis.data;
  if (!daten) return zeigeStand(OHNE_NUMMER[ergebnis.state]);
  warAngemeldet = true;
  zeichne();
  if (bezahlt && agentInfo(daten).number) inOrdnungUm = Date.now();
  frageSpaeterNach(numberPollDelayMs(daten, abfragen + 1));
}

function pruefeBeiRueckkehr() {
  if (document.visibilityState !== "visible") return;
  if (Date.now() - inOrdnungUm >= RECHECK_MIN_MS) lade();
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
    if (istAbgemeldet(fehler)) return zeigeAbgemeldet();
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

function starte() {
  document.addEventListener("visibilitychange", pruefeBeiRueckkehr);
  beiRueckkehrAusZwischenspeicher(() => {
    element("nrPruefen").disabled = false;
    pruefeBeiRueckkehr();
  });
  lade();
}

if (!ziehtUm()) starte();
