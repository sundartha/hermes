import { STRIPE_FREIGABE_ENDUNG } from "../gemeinsam/erfundene-geheimnisse.js";

const ANLEGBAR = /^(customer|usage|automatic_payment_methods\[enabled\]|payment_method_types\[\d*\]|expand\[\d*\])$/;
const AM_ABO = /^(default_payment_method|proration_behavior|expand\[\d*\])$/;
const HTTP_FALSCHE_ANFRAGE = 400;
const HTTP_NICHT_DA = 404;

const abgelehnt = (message) => Response.json({ error: { type: "invalid_request_error", message } }, { status: HTTP_FALSCHE_ANFRAGE });

export const einrichtung = (felder) => ({
  id: "seti_kunde",
  object: "setup_intent",
  usage: "off_session",
  status: "requires_payment_method",
  payment_method: null,
  automatic_payment_methods: { enabled: true },
  ...felder,
  client_secret: `${felder.id ?? "seti_kunde"}${STRIPE_FREIGABE_ENDUNG}`,
});

export const einrichtungFehlt = (kennung) =>
  Response.json({ error: { type: "invalid_request_error", code: "resource_missing", param: "intent", message: `No such setupintent: '${kennung}'` } }, { status: HTTP_NICHT_DA });

export const setztZahlungsmittel = (felder) => felder.has("default_payment_method");

export function zahlungsmittelVerwaltung(hinterlegt) {
  const alle = () => [...hinterlegt.values()].filter(({ object }) => object === "setup_intent");

  function anlegen(felder) {
    const unbekannt = [...felder.keys()].find((name) => !ANLEGBAR.test(name));
    if (unbekannt) return abgelehnt(`Received unknown parameter: ${unbekannt}`);
    const kunde = felder.get("customer");
    if (kunde !== null && !hinterlegt.has(kunde)) return abgelehnt(`No such customer: '${kunde}'`);
    const festeZahlungsarten = [...felder.keys()].some((name) => name.startsWith("payment_method_types"));
    const neu = einrichtung({
      id: `seti_neu_${alle().length + 1}`,
      customer: kunde,
      usage: felder.get("usage") ?? "off_session",
      automatic_payment_methods: festeZahlungsarten ? null : { enabled: felder.get("automatic_payment_methods[enabled]") !== "false" },
    });
    hinterlegt.set(neu.id, neu);
    return Response.json(neu);
  }

  function eingeben(clientSecret, zahlungsmittel) {
    const offen = alle().find(({ client_secret }) => client_secret === clientSecret);
    if (!offen) throw new Error("Zu diesem clientSecret gibt es bei Stripe keine Einrichtung");
    Object.assign(offen, { status: "succeeded", payment_method: zahlungsmittel });
    return offen.id;
  }

  function amAboHinterlegen(abo, felder) {
    const unbekannt = [...felder.keys()].find((name) => !AM_ABO.test(name));
    if (unbekannt) return abgelehnt(`Testaufbau: ${unbekannt} zusammen mit dem Zahlungsmittel bildet die Attrappe nicht nach`);
    const mittel = felder.get("default_payment_method");
    const gehoertDemKunden = alle().some(({ status, customer, payment_method }) => status === "succeeded" && customer === abo.customer && payment_method === mittel);
    if (!gehoertDemKunden) return abgelehnt(`The customer does not have a payment method with the ID ${mittel}.`);
    Object.assign(abo, { default_payment_method: mittel });
    return null;
  }

  return { anlegen, eingeben, amAboHinterlegen };
}
