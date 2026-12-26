export const STAGING_ADRESSE = "https://hermes-staging-erpv.onrender.com";
export const STAGING_DIENST = "srv-db1322psrm7s739r1ed0";
export const STAGING_GRUPPEN = Object.freeze({ last: "staging-last", normal: "staging-echt" });

const UMGEBUNG_CI = "ci";
const UMGEBUNG_STAGING = "staging";
const LOKALE_NAMEN = Object.freeze(["127.0.0.1", "localhost"]);
const KEIN_PORT = "";

export class LastlaufAbbruch extends Error {
  constructor(grund, satz) {
    const text = satz === undefined ? grund : `${grund}: ${satz}`;
    super(`Staging-Lastlauf abgebrochen: ${text}`);
    this.name = "LastlaufAbbruch";
    this.grund = grund;
    this.text = text;
  }
}

export function abbruch(grund, satz) {
  throw new LastlaufAbbruch(grund, satz);
}

export function pruefeUmstellZiel({ dienst, gruppen }) {
  const gruppenFest = Object.entries(STAGING_GRUPPEN).every(([modus, name]) => gruppen?.[modus] === name);
  if (dienst !== STAGING_DIENST || !gruppenFest) {
    abbruch("umstellziel_unerlaubt", `Umgestellt wird nur hermes-staging mit den Gruppen ${Object.values(STAGING_GRUPPEN).join(" und ")}.`);
  }
}

function zerlege(adresse) {
  if (typeof adresse !== "string" || adresse.length === 0) return undefined;
  try {
    return new URL(adresse);
  } catch {
    return undefined;
  }
}

function hatZugangsdaten(ziel) {
  return ziel.username !== "" || ziel.password !== "";
}

function istLokal(ziel) {
  return ziel.protocol === "http:" && LOKALE_NAMEN.includes(ziel.hostname) && ziel.port !== KEIN_PORT;
}

function istStaging(ziel) {
  return ziel.origin === STAGING_ADRESSE;
}

const PRUEFUNGEN = Object.freeze({
  [UMGEBUNG_CI]: istLokal,
  [UMGEBUNG_STAGING]: istStaging,
});

export function zielErlaubt(adresse, umgebung) {
  const ziel = zerlege(adresse);
  if (ziel === undefined) return { erlaubt: false, grund: "adresse_unlesbar" };
  if (hatZugangsdaten(ziel)) return { erlaubt: false, grund: "zugangsdaten_in_adresse" };
  if (!Object.hasOwn(PRUEFUNGEN, umgebung)) return { erlaubt: false, grund: "umgebung_unbekannt" };
  if (!PRUEFUNGEN[umgebung](ziel)) return { erlaubt: false, grund: "ziel_nicht_erlaubt" };
  return { erlaubt: true, grund: "" };
}

export async function fuehreAusWennErlaubt(adresse, umgebung, aufruf) {
  const urteil = zielErlaubt(adresse, umgebung);
  if (!urteil.erlaubt) throw new Error(`Lastlauf abgebrochen: ${urteil.grund}`);
  return aufruf(new URL(adresse).origin);
}
