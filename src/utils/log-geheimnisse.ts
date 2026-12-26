const VERBORGEN = "***";
const GEHEIMNIS_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PWD)$/i;
const GEHEIMNIS_MINDESTLAENGE = 16;
const HERZSCHLAG_ADRESSE_NAME = "HERZSCHLAG_URL";

type Eintrag = [name: string, wert: string];

const geheimnisWerte = new Set<string>();

function istGeheimnis([name, wert]: Eintrag): boolean {
  if (name === HERZSCHLAG_ADRESSE_NAME) return wert.length > 0;
  return GEHEIMNIS_NAME.test(name) && wert.length >= GEHEIMNIS_MINDESTLAENGE;
}

export function merkeLogGeheimnisse(umgebung: Readonly<Record<string, string | undefined>>): void {
  const werte = Object.entries(umgebung).flatMap(([name, wert]) =>
    wert !== undefined && istGeheimnis([name, wert]) ? [wert] : [],
  );
  for (const wert of werte.sort((links, rechts) => rechts.length - links.length)) geheimnisWerte.add(wert);
}

export function merkeLogGeheimnis(wert: string | undefined): void {
  if (wert) geheimnisWerte.add(wert);
}

export function ersetzeLogGeheimnisse(text: string): string {
  return [...geheimnisWerte].reduce((rest, wert) => rest.replaceAll(wert, VERBORGEN), text);
}
