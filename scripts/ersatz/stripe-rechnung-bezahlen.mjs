import { antworteJson, HTTP_NICHT_BEZAHLT, HTTP_OK } from "./hilfe.mjs";
import { fehltBeiStripe, lehneAb, vollBeiStripe } from "./stripe-bestand.mjs";
import { lehneOhneRueckkehrAb } from "./stripe-zahlung-bestaetigen.mjs";
import { ABGELEHNT, brauchtBestaetigung, FREIGABE, GELINGT, kenntAusgang } from "./stripe-zahlungen.mjs";

const ZAHLUNGSMITTEL = "payment_method";
const OHNE_KUNDE = "off_session";
const FELDER = new Set([ZAHLUNGSMITTEL, OHNE_KUNDE]);
const FREIGABE_OHNE_KUNDE = Object.freeze({ ausgang: ABGELEHNT, code: "authentication_required" });
const CODE_JE_AUSGANG = Object.freeze({ [ABGELEHNT]: "card_declined", [FREIGABE]: "invoice_payment_intent_requires_action" });

const istAusgangVollstaendig = ({ zahlung = GELINGT }) => kenntAusgang(zahlung);

const versuchZu = (zahlung, kundeIstDa) => (zahlung === FREIGABE && !kundeIstDa ? FREIGABE_OHNE_KUNDE : { ausgang: zahlung, code: CODE_JE_AUSGANG[zahlung] });

export function erzeugeRechnungsBezahlung({ rechnungen, zahlungen, zahlungsmittel }) {
  const ausgaenge = new Map();

  const hindernisFuer = ({ id, status, customer }, form) => {
    const unbekannt = [...form.keys()].find((name) => !FELDER.has(name));
    if (unbekannt) return `der Ersatz kennt das Feld ${unbekannt} beim Bezahlen einer Rechnung nicht`;
    if (status !== "open") return `nur eine offene Rechnung laesst sich bezahlen, diese ist ${status}`;
    if (zahlungen.laeuftFuer(id)) return "die Zahlung der Rechnung laeuft schon";
    const mittel = zahlungsmittel.get(form.get(ZAHLUNGSMITTEL));
    return mittel?.customer && mittel.customer === customer ? null : "das Zahlungsmittel gehoert nicht zum Kunden der Rechnung";
  };

  return {
    ausgaenge: { speicher: ausgaenge, neu: (ausgang) => ausgang, istVollstaendig: istAusgangVollstaendig },
    bezahle(antwort, id, roh) {
      const rechnung = rechnungen.get(id);
      if (!rechnung) return fehltBeiStripe(antwort);
      const form = new URLSearchParams(roh);
      const hindernis = hindernisFuer(rechnung, form);
      if (hindernis) return lehneAb(antwort, hindernis);
      if (!zahlungen.platzFrei(id)) return vollBeiStripe(antwort, "zu viele Zahlungen");
      const { ausgang, code } = versuchZu((ausgaenge.get(id) ?? ausgaenge.get(form.get(ZAHLUNGSMITTEL)))?.zahlung ?? GELINGT, form.get(OHNE_KUNDE) === "false");
      const zahlung = zahlungen.zieheEin(rechnung, { ausgang, zahlungsmittel: form.get(ZAHLUNGSMITTEL) });
      if (brauchtBestaetigung(ausgang)) return lehneOhneRueckkehrAb(antwort);
      if (code) return antworteJson(antwort, HTTP_NICHT_BEZAHLT, { error: { type: "card_error", code, message: "die Zahlung ist nicht gelungen", payment_intent: zahlung } });
      return antworteJson(antwort, HTTP_OK, rechnungen.get(id));
    },
  };
}
