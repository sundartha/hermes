import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aboNeu, BEENDET } from "./stripe-abos.mjs";
import { fehltBeiStripe, lehneAb, plusMonate } from "./stripe-bestand.mjs";
import { phaseUm, zeitraumVon } from "./stripe-zeitplaene.mjs";

const istGekuendigtBis = ({ cancel_at_period_end: zumEnde, cancel_at: am }, ende) => zumEnde || (am !== null && am <= ende);

function hindernisFuerMonatswechsel(abo, jetzt) {
  if (abo.status === BEENDET) return "das Abo ist schon beendet";
  const [{ current_period_end: ende }] = abo.items.data;
  return Number.isInteger(jetzt) && jetzt >= ende ? null : `jetzt in Sekunden ist noetig, fruehestens das Ende der Periode ${ende}`;
}

export function erzeugeMonatswechsel({ abos, zeitplaene, preisZu, loeseZeitplan }) {
  const beende = (abo, { am, zeitplanStatus }) => {
    const zeitplan = zeitplaene.get(abo.schedule);
    if (zeitplan) zeitplaene.set(zeitplan.id, { ...zeitplan, status: zeitplanStatus, current_phase: null });
    return { ...abo, status: BEENDET, ended_at: am, schedule: null };
  };

  const mitPeriode = (abo, posten, beginn) => {
    const periode = { current_period_start: beginn, current_period_end: plusMonate(beginn, 1) };
    return aboNeu({ ...abo, items: { data: posten.map((eintrag) => ({ ...eintrag, ...periode })) } });
  };

  const nachPhase = (abo, { zeitplan, phase, beginn }) => {
    zeitplaene.set(zeitplan.id, { ...zeitplan, current_phase: zeitraumVon(phase) });
    const { automatic_tax: steuer = { enabled: false }, default_payment_method: karte = null } = { ...zeitplan.default_settings, ...phase };
    const posten = phase.items.map(({ price, quantity }, stelle) => ({ ...abo.items.data[stelle], price: preisZu(price), quantity }));
    return mitPeriode({ ...abo, automatic_tax: steuer, default_payment_method: karte }, posten, beginn);
  };

  const naechsterMonat = (abo) => {
    const [{ current_period_end: beginn }] = abo.items.data;
    if (istGekuendigtBis(abo, beginn)) return beende(abo, { am: abo.cancel_at ?? beginn, zeitplanStatus: "canceled" });
    const zeitplan = zeitplaene.get(abo.schedule);
    if (!zeitplan) return mitPeriode(abo, abo.items.data, beginn);
    const phase = phaseUm(zeitplan.phases, beginn);
    if (phase) return nachPhase(abo, { zeitplan, phase, beginn });
    if (zeitplan.end_behavior === "cancel") return beende(abo, { am: beginn, zeitplanStatus: "completed" });
    loeseZeitplan(zeitplan);
    return mitPeriode({ ...abo, schedule: null }, abo.items.data, beginn);
  };

  return (antwort, { abo: id, jetzt }) => {
    const abo = abos.get(id);
    if (!abo) return fehltBeiStripe(antwort);
    const hindernis = hindernisFuerMonatswechsel(abo, jetzt);
    if (hindernis) return lehneAb(antwort, hindernis);
    const danach = naechsterMonat(abo);
    abos.set(id, danach);
    return antworteJson(antwort, HTTP_OK, danach);
  };
}
