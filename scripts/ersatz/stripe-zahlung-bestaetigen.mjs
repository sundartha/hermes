import { antworteJson, HTTP_NICHT_BEZAHLT, HTTP_OK, HTTP_UNGUELTIG } from "./hilfe.mjs";
import { fehltBeiStripe, lehneAb } from "./stripe-bestand.mjs";
import { ABGELEHNT, UNBESTAETIGT } from "./stripe-zahlungen.mjs";

const ZAHLUNGSMITTEL = "payment_method";
const RUECKKEHR = "return_url";
const FELDER = new Set([ZAHLUNGSMITTEL, RUECKKEHR]);

export const lehneOhneRueckkehrAb = (antwort) =>
  antworteJson(antwort, HTTP_UNGUELTIG, {
    error: { type: "invalid_request_error", code: "payment_intent_redirect_confirmation_without_return_url", message: "die Zahlungsart leitet weiter und braucht return_url" },
  });

function hindernisFuer(zahlung, form) {
  const unbekannt = [...form.keys()].find((name) => !FELDER.has(name));
  if (unbekannt) return `der Ersatz kennt das Feld ${unbekannt} beim Bestaetigen einer Zahlung nicht`;
  if (zahlung.status !== UNBESTAETIGT) return `nur eine unbestaetigte Zahlung laesst sich bestaetigen, diese ist ${zahlung.status}`;
  const mittel = form.get(ZAHLUNGSMITTEL) ?? zahlung.payment_method;
  return mittel === zahlung.payment_method ? null : "der Ersatz bestaetigt eine Zahlung nur mit ihrem eigenen Zahlungsmittel";
}

export const bestaetigeZahlung = (zahlungen) => (antwort, id, roh) => {
  const zahlung = zahlungen.speicher.get(id);
  if (!zahlung) return fehltBeiStripe(antwort);
  const form = new URLSearchParams(roh);
  const hindernis = hindernisFuer(zahlung, form);
  if (hindernis) return lehneAb(antwort, hindernis);
  const rueckkehr = form.get(RUECKKEHR);
  if (!rueckkehr) return lehneOhneRueckkehrAb(antwort);
  const { ausgang, zahlung: danach } = zahlungen.bestaetige(zahlung, rueckkehr);
  if (ausgang === ABGELEHNT) return antworteJson(antwort, HTTP_NICHT_BEZAHLT, { error: { type: "card_error", code: "card_declined", message: "die Zahlung ist nicht gelungen", payment_intent: danach } });
  return antworteJson(antwort, HTTP_OK, danach);
};
