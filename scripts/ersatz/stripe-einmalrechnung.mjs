import { antworteJson, HTTP_OK, musterVon, weg } from "./hilfe.mjs";
import { aufGebaut, fehltBeiStripe, kennung, lehneAb, liste, stempel, unterfelder, vollBeiStripe } from "./stripe-bestand.mjs";
import { RECHNUNGEN, rechnungNeu } from "./stripe-rechnungen.mjs";

const ABSCHLUSS_VORLAGE = "/v1/invoices/{invoice}/finalize";
const ABSCHLUSS_MUSTER = musterVon(ABSCHLUSS_VORLAGE);
const RECHNUNGSPOSTEN = "/v1/invoiceitems";
const ENTWURF = "draft";
const FELDER_RECHNUNG = new Set(["customer", "collection_method", "auto_advance", "pending_invoice_items_behavior", "automatic_tax[enabled]"]);
const FELDER_POSTEN = new Set(["customer", "invoice", "pricing[price]"]);
const FELDER_ABSCHLUSS = new Set(["auto_advance"]);
const FESTE_WERTE = Object.freeze({ collection_method: "charge_automatically", auto_advance: "false", pending_invoice_items_behavior: "exclude" });

const unbekanntesFeld = (form, bekannt) => [...form.keys()].find((name) => !bekannt.has(name) && !name.startsWith("metadata["));
const abweichung = (form) => Object.entries(FESTE_WERTE).find(([name, wert]) => form.get(name) !== wert)?.[0];

function erzeugeEinmalrechnungen({ kunden, rechnungen, zahlungen, preisZu }) {
  const entwurf = (antwort, id, weiter) => {
    const rechnung = rechnungen.get(id);
    if (!rechnung) return fehltBeiStripe(antwort);
    return rechnung.status === ENTWURF ? weiter(rechnung) : lehneAb(antwort, `nur ein Entwurf laesst sich aendern, diese Rechnung ist ${rechnung.status}`);
  };

  return {
    legeAn(antwort, roh) {
      const form = new URLSearchParams(roh);
      const feld = unbekanntesFeld(form, FELDER_RECHNUNG) ?? abweichung(form);
      if (feld) return lehneAb(antwort, `der Ersatz kennt ${feld} beim Anlegen einer Rechnung so nicht`);
      const customer = form.get("customer");
      if (!kunden.has(customer)) return fehltBeiStripe(antwort);
      if (!aufGebaut(rechnungen)) return vollBeiStripe(antwort, "zu viele Rechnungen");
      const mitSteuer = form.get("automatic_tax[enabled]") === "true";
      const rechnung = rechnungNeu({ customer, status: ENTWURF, automatic_tax: { enabled: mitSteuer }, metadata: unterfelder(roh, "metadata[") });
      rechnungen.set(rechnung.id, rechnung);
      return antworteJson(antwort, HTTP_OK, rechnung);
    },
    legePostenAn(antwort, roh) {
      const form = new URLSearchParams(roh);
      const feld = unbekanntesFeld(form, FELDER_POSTEN);
      if (feld) return lehneAb(antwort, `der Ersatz kennt das Feld ${feld} an einem Posten nicht`);
      return entwurf(antwort, form.get("invoice"), (rechnung) => {
        const preis = preisZu(form.get("pricing[price]"));
        const { unit_amount: amount, currency } = preis;
        if (rechnung.customer !== form.get("customer")) return lehneAb(antwort, "die Rechnung gehoert einem anderen Kunden");
        const { id: invoice, customer } = rechnung;
        const zeit = stempel();
        const posten = { id: kennung("ii"), object: "invoiceitem", date: zeit.created, livemode: false, amount, currency, customer, discountable: true, invoice, period: { start: zeit.created, end: zeit.created }, proration: false, quantity: 1, quantity_decimal: "1", pricing: { type: "price_details", price_details: { price: preis.id, product: preis.product }, unit_amount_decimal: String(amount) } };
        const total = rechnung.total + amount;
        const betraege = { subtotal: total, total, amount_due: total, amount_remaining: total };
        rechnungen.set(invoice, { ...rechnung, ...betraege, currency, lines: liste(`${RECHNUNGEN}/${invoice}/lines`, []) });
        return antworteJson(antwort, HTTP_OK, posten);
      });
    },
    schliesseAb(antwort, id, roh) {
      const feld = unbekanntesFeld(new URLSearchParams(roh), FELDER_ABSCHLUSS);
      if (feld) return lehneAb(antwort, `der Ersatz kennt das Feld ${feld} beim Abschliessen nicht`);
      return entwurf(antwort, id, (rechnung) => {
        if (!zahlungen.platzFrei(id)) return vollBeiStripe(antwort, "zu viele Zahlungen");
        rechnungen.set(id, { ...rechnung, status: "open" });
        zahlungen.bereiteVor(rechnungen.get(id));
        return antworteJson(antwort, HTTP_OK, rechnungen.get(id));
      });
    },
  };
}

export function einmalrechnungsWege(bestand) {
  const { legeAn, legePostenAn, schliesseAb } = erzeugeEinmalrechnungen(bestand);
  return [
    [weg("POST", RECHNUNGEN), ({ antwort, roh }) => legeAn(antwort, roh)],
    [weg("POST", RECHNUNGSPOSTEN), ({ antwort, roh }) => legePostenAn(antwort, roh)],
    [weg("POST", ABSCHLUSS_VORLAGE), ({ antwort, pfad, roh }) => schliesseAb(antwort, decodeURIComponent(ABSCHLUSS_MUSTER.exec(pfad)[1]), roh)],
  ];
}
