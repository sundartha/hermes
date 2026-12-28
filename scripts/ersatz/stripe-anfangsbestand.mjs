import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, lehneAb, vollBeiStripe } from "./stripe-bestand.mjs";

const istListeMitKennungen = (wert) => Array.isArray(wert) && wert.every((eintrag) => typeof eintrag?.id === "string" && eintrag.id !== "");

export function erzeugeAnfangsbestand(arten) {
  const namen = Object.keys(arten);
  const gueltig = (bestand) => {
    const genannt = Object.entries(bestand);
    return genannt.length > 0 && genannt.every(([name, eintraege]) => namen.includes(name) && istListeMitKennungen(eintraege));
  };

  const unvollstaendig = ({ istVollstaendig = () => true, eintraege }) => eintraege.find((eintrag) => !istVollstaendig(eintrag));

  return (antwort, bestand) => {
    if (!gueltig(bestand)) return lehneAb(antwort, `noetig ist mindestens eine Liste aus ${namen.join(", ")}, jeder Eintrag mit id`);
    const gewaehlt = namen.filter((name) => bestand[name]).map((name) => ({ ...arten[name], eintraege: bestand[name] }));
    const luecke = gewaehlt.map(unvollstaendig).find(Boolean);
    if (luecke) return lehneAb(antwort, `Eintrag ${luecke.id} ist unvollstaendig`);
    const passt = ({ speicher, eintraege }) => aufGebaut(speicher, new Set(eintraege.map(({ id }) => id).filter((id) => !speicher.has(id))).size);
    if (!gewaehlt.every(passt)) return vollBeiStripe(antwort, "Speicher voll");
    for (const { speicher, neu, eintraege } of gewaehlt) for (const eintrag of eintraege) speicher.set(eintrag.id, neu(eintrag));
    return antworteJson(antwort, HTTP_OK, { angelegt: gewaehlt.reduce((summe, { eintraege }) => summe + eintraege.length, 0) });
  };
}
