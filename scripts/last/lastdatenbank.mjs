import { abbruch } from "./ziel.mjs";

export const LASTDATENBANK = "hermes_last";
const STANDARD_PORT = "5432";
const GESCHWAERZT = "***";

function unbrauchbar(satz) {
  return abbruch("datenbank_adresse_unbrauchbar", `STAGING_DATENBANK_URL ${satz}. Dort gehört die externe Adresse der normalen Datenbank von Staging hin.`);
}

function zerlege(adresse) {
  try {
    const url = new URL(adresse);
    return { url, name: decodeURIComponent(url.pathname.slice(1)), nutzer: decodeURIComponent(url.username), kennwort: decodeURIComponent(url.password) };
  } catch {
    return unbrauchbar("ist nicht lesbar");
  }
}

export function leseLastdatenbank(normaleAdresse) {
  const { url, name, nutzer, kennwort } = zerlege(normaleAdresse);
  if (name === "") unbrauchbar("nennt keine Datenbank");
  if (name === LASTDATENBANK) unbrauchbar(`nennt selbst ${LASTDATENBANK}`);
  const { hostname: rechner, port, username, password } = url;
  const geheim = [rechner, nutzer, username, kennwort, password].filter((wert) => wert !== "").sort((einer, anderer) => anderer.length - einer.length);
  url.pathname = `/${LASTDATENBANK}`;
  return {
    adresse: url.href,
    zugang: { PGHOST: rechner, PGPORT: port || STANDARD_PORT, PGUSER: nutzer, PGPASSWORD: kennwort },
    ohneZugang: (text) => geheim.reduce((rest, wert) => rest.replaceAll(wert, GESCHWAERZT), text),
  };
}

export async function legeLastdatenbankNeuAn({ name, abfrage }) {
  if (name !== LASTDATENBANK) abbruch("loeschen_verboten", `Gelöscht und neu angelegt wird nur die Datenbank ${LASTDATENBANK}.`);
  await abfrage(`DROP DATABASE IF EXISTS ${LASTDATENBANK} WITH (FORCE)`);
  await abfrage(`CREATE DATABASE ${LASTDATENBANK}`);
}
