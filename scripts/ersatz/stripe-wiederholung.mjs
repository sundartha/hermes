import { antworteJson, fangeAntwortAuf, HTTP_UNGUELTIG } from "./hilfe.mjs";
import { aufGebaut, vollBeiStripe } from "./stripe-bestand.mjs";

export function erzeugeWiederholung() {
  const ausgefuehrt = new Map();

  return async (kontext, fuehreAus) => {
    const { antwort, anfrage, methode, pfad, roh } = kontext;
    const schluessel = methode === "POST" ? anfrage.headers["idempotency-key"] : undefined;
    if (!schluessel) return fuehreAus(kontext);
    const auftrag = `${pfad}\n${roh}`;
    const bekannt = ausgefuehrt.get(schluessel);
    if (bekannt && bekannt.auftrag !== auftrag) {
      return antworteJson(antwort, HTTP_UNGUELTIG, { error: { type: "idempotency_error", message: "der Idempotency-Key gehoert zu einer anderen Anfrage" } });
    }
    if (bekannt) return bekannt.gibWeiter(antwort);
    if (!aufGebaut(ausgefuehrt)) return vollBeiStripe(antwort, "zu viele Idempotency-Keys");
    const { auffang, beendet, gibWeiter, status } = fangeAntwortAuf();
    fuehreAus({ ...kontext, antwort: auffang });
    await beendet;
    if (status() < HTTP_UNGUELTIG) ausgefuehrt.set(schluessel, { auftrag, gibWeiter });
    return gibWeiter(antwort);
  };
}
