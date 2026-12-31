const HOECHSTTIEFE_EXPAND = 4;
const NUR_AUF_WUNSCH_GANZ = ["latest_invoice", "discounts"];

const rabatte = (cent) => (cent > 0 ? [{ amount: cent, discount: "di_gutschein" }] : []);

export function kaufrechnung({ id = "in_kauf", monat = { cent: 799, rabatt: 0 }, einrichtung = { cent: 200, rabatt: 0 }, faellig, beginn = 1_767_225_600, ende = 1_769_904_000 }) {
  const monatszeile = {
    object: "line_item",
    amount: monat.cent,
    discount_amounts: rabatte(monat.rabatt),
    period: { start: beginn, end: ende },
    parent: { type: "subscription_item_details", invoice_item_details: null, subscription_item_details: { proration: false } },
  };
  const einrichtungszeile = einrichtung && {
    object: "line_item",
    amount: einrichtung.cent,
    discount_amounts: rabatte(einrichtung.rabatt),
    period: { start: beginn, end: beginn },
    parent: { type: "invoice_item_details", invoice_item_details: { proration: false }, subscription_item_details: null },
  };
  return {
    id,
    object: "invoice",
    billing_reason: "subscription_create",
    currency: "eur",
    amount_due: faellig,
    amount_paid: faellig,
    lines: { object: "list", data: [einrichtungszeile, monatszeile].filter(Boolean), has_more: false },
  };
}

function alsKennung(wert) {
  if (Array.isArray(wert)) return wert.map(alsKennung);
  return wert?.id ?? wert;
}

export function aboWieStripe(abo, { searchParams } = { searchParams: new URLSearchParams() }, ort = "data.") {
  const ganz = new Set(searchParams.getAll("expand[]").filter((pfad) => pfad.startsWith(ort)).map((pfad) => pfad.slice(ort.length).split(".", 1)[0]));
  const zugeklappt = NUR_AUF_WUNSCH_GANZ.filter((feld) => feld in abo && !ganz.has(feld));
  return { ...abo, ...Object.fromEntries(zugeklappt.map((feld) => [feld, alsKennung(abo[feld])])) };
}

export const expandZuTief = ({ searchParams }) => searchParams.getAll("expand[]").some((pfad) => pfad.split(".").length > HOECHSTTIEFE_EXPAND);
