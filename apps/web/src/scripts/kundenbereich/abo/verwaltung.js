import { fuelleText, getLang, t } from "../../../lib/i18n.js";
import { formatPlanPrice, planName } from "../../../lib/plans.js";
import { el } from "../../../lib/render.js";
import { fill, invoiceDay, periodEndDay } from "../../../lib/subscribe.js";
import { verwirfAngebot, zeigeAngebot } from "./angebot.js";

const MITTEL = Object.freeze({
  card: () => t("buchen.mittelKarte"),
  sepa_debit: () => t("buchen.mittelLastschrift"),
  paypal: () => "PayPal",
  klarna: () => "Klarna",
  link: () => "Link",
});

const element = (id) => document.getElementById(id);
const geld = (cents, currency) => formatPlanPrice(cents, currency, getLang());
const istFaellig = ({ dueCents }) => dueCents !== null;

function zeile(id, werte) {
  const block = element(id);
  block.hidden = !werte;
  if (!werte) return;
  for (const [auswahl, text] of werte) block.querySelector(auswahl).textContent = text;
}

function zustandDesAbos({ zustand, cancelAt }) {
  if (zustand === "zahlung_offen") return { name: "offen", text: t("buchen.zahlungOffen") };
  if (cancelAt) return { name: "gekuendigt", text: t("buchen.gekuendigt") };
  return { name: "aktiv", text: t("buchen.aktiv") };
}

function zeichneKarte(abo) {
  element("tarifName").textContent = planName(abo.planSlug);
  const { name, text } = zustandDesAbos(abo);
  element("aboAbzeichen").dataset.zustand = name;
  element("aboAbzeichen").textContent = text;
  element("aboMonat").textContent = geld(abo.priceCents, abo.currency);
  const { nextCharge, cancelAt } = abo;
  zeile("aboAbbuchung", nextCharge && [["dt", fill(t("buchen.amTag"), { tag: periodEndDay(nextCharge.at) })], ["dd", geld(nextCharge.amountCents, nextCharge.currency)]]);
  zeile("aboEndtag", cancelAt && [["dd", periodEndDay(cancelAt)]]);
}

const faelligerBetrag = ({ dueCents, currency }) => geld(dueCents, currency);

function zeichneOffen({ zustand }, rechnungen, publishableKey) {
  const offen = zustand === "zahlung_offen";
  const faellig = rechnungen.filter(istFaellig);
  const nichtsFaellig = faellig.length === 0;
  zeile("aboOffenZeile", faellig.length === 1 && [["dd", faelligerBetrag(faellig[0])]]);
  element("aboOffen").hidden = !offen;
  for (const id of ["aboOffenBetraege", "aboMittelSofort"]) element(id).hidden = nichtsFaellig;
  const neuesMittelHilft = !nichtsFaellig && Boolean(publishableKey);
  for (const id of ["aboOffenHilfe", "aboOffenTun"]) element(id).hidden = !neuesMittelHilft;
  element("aboOffenKontakt").hidden = neuesMittelHilft;
  const posten = faellig
    .map((rechnung) => fill(t("buchen.offenPosten"), { betrag: faelligerBetrag(rechnung), tag: periodEndDay(rechnung.createdAt) }))
    .join(t("buchen.offenUnd"));
  fuelleText(element("aboOffenBetraege"), "buchen.offenBetraege", { posten });
  element("aboMittelSofort").textContent = nichtsFaellig ? "" : fill(t("buchen.mittelSofort"), { posten });
}

function zeichneVormerkungen({ zustand, planSlug, cancelAt, scheduledChange }) {
  zeile("aboEnde", cancelAt && [["h3", fill(t("buchen.endetTitel"), { tag: periodEndDay(cancelAt) })]]);
  element("aboEndeWeiter").hidden = zustand !== "aktiv";
  zeile(
    "aboWechsel",
    scheduledChange && [
      ["h3", fill(t("buchen.wechselTitel"), { tag: periodEndDay(scheduledChange.at), tarif: planName(scheduledChange.planSlug) })],
      ["p", fill(t("buchen.wechselText"), { tarif: planName(planSlug) })],
    ],
  );
  element("beimTarifBleiben").hidden = zustand !== "aktiv";
  element("beimTarifBleiben").textContent = fill(t("buchen.bleiben"), { tarif: planName(planSlug) });
}

function zeichneKuendigung({ planSlug, currentPeriodEnd, cancelAt, scheduledChange }) {
  element("aboKuendigenZeile").hidden = Boolean(cancelAt);
  element("aboKuendigung").hidden = true;
  element("aboKuendigungWechsel").hidden = !scheduledChange;
  element("aboKuendigungWechsel").textContent = scheduledChange
    ? fill(t("buchen.kuendigungHebtWechselAuf"), { ziel: planName(scheduledChange.planSlug), tarif: planName(planSlug) })
    : "";
  const schluessel = currentPeriodEnd ? "buchen.kuendigungEnde" : "buchen.kuendigungEndeOffen";
  element("aboKuendigungEnde").textContent = fill(t(schluessel), { tarif: planName(planSlug), tag: periodEndDay(currentPeriodEnd) });
}

function mittelInWorten(mittel) {
  if (!mittel) return t("buchen.mittelKeines");
  const art = (MITTEL[mittel.type] ?? (() => t("buchen.mittelAndere")))();
  return mittel.last4 ? `${art} •••• ${mittel.last4}` : art;
}

function zeichneMittel(mittel, publishableKey) {
  element("aboMittel").textContent = mittelInWorten(mittel);
  const name = t(mittel ? "buchen.mittelAendern" : "buchen.mittelHinterlegen");
  element("offenMittelAendern").textContent = name;
  element("mittelAendern").textContent = t(mittel ? "konto.aendern" : "buchen.hinterlegen");
  element("mittelAendern").setAttribute("aria-label", name);
  element("aboMittelTun").hidden = !publishableKey;
  element("aboMittelKontakt").hidden = Boolean(publishableKey);
}

function rechnungsStand({ status, dueCents }) {
  if (dueCents !== null) return el(document, "em", "", t("buchen.rechnungOffen"));
  return status === "paid" ? "" : el(document, "span", "", t("buchen.rechnungUnbezahlt"));
}

function rechnungsZeile(rechnung) {
  const tag = invoiceDay(rechnung.createdAt);
  const eintrag = el(document, "li");
  const vom = el(document, "span", "", tag);
  vom.append(" ", rechnungsStand(rechnung));
  eintrag.append(vom, el(document, "span", "", geld(rechnung.amountCents, rechnung.currency)));
  if (rechnung.pdfUrl) {
    const verweis = el(document, "a", "", "PDF");
    verweis.href = rechnung.pdfUrl;
    verweis.setAttribute("aria-label", fill(t("buchen.rechnungPdf"), { tag }));
    eintrag.append(verweis);
  }
  return eintrag;
}

export function zeigeVerwaltung({ subscription, paymentMethod, invoices, publishableKey }) {
  zeichneKarte(subscription);
  zeichneOffen(subscription, invoices, publishableKey);
  zeichneVormerkungen(subscription);
  zeichneMittel(paymentMethod, publishableKey);
  element("aboRechnungenZeile").hidden = invoices.length === 0;
  element("aboRechnungen").replaceChildren(...invoices.map(rechnungsZeile));
  zeichneKuendigung(subscription);
  zeigeAngebot({ subscription, publishableKey });
}

const ANGABEN_DES_KUNDEN = [
  "#aboMonat, #aboMittel, #aboMittelSofort, #aboOffenBetraege, #aboKuendigungEnde, #aboKuendigungWechsel, #beimTarifBleiben",
  "[data-angabe], [data-hochstufung] button, [data-herabstufung] button",
  "#aboAbbuchung :is(dt, dd), :is(#aboEndtag, #aboOffenZeile) dd, #aboEnde h3, #aboWechsel :is(h3, p)",
].join();

export function leereVerwaltung() {
  verwirfAngebot();
  element("aboRechnungen").replaceChildren();
  for (const angabe of document.querySelectorAll(ANGABEN_DES_KUNDEN)) angabe.textContent = "";
}
