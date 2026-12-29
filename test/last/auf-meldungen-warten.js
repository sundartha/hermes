import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { warteBis } from "../pg-helpers.js";

const kurzform = ({ ereignis, pfad, formular }) => ereignis ?? [pfad, formular?.CallbackSource].filter(Boolean).join(" ");

export function warteAufMeldungen(t, empfaenger, { worauf, bedingung }) {
  const was = () => `${worauf}, bisher gemeldet: ${empfaenger.meldungen().map(kurzform).join(", ") || "nichts"}`;
  return warteAuf(was, () => warteBis(t, { quellen: [empfaenger.quelle] }, () => bedingung(empfaenger.meldungen())), t.signal);
}
