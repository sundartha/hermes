import { datenbankId } from "./ressourcen-render.mjs";
import { abbruch } from "./ziel.mjs";

export const LASTDATENBANK = "hermes_last";
const STANDARD_PORT = "5432";
const GESCHWAERZT = "***";
const GRUND_ADRESSE = "datenbank_adresse_unbrauchbar";

function unbrauchbar(satz) {
  return abbruch(GRUND_ADRESSE, `STAGING_DATENBANK_URL ${satz}. Dort gehört die externe Adresse der normalen Datenbank von Staging hin.`);
}

function zerlege(adresse) {
  try {
    const url = new URL(adresse);
    return { url, name: decodeURIComponent(url.pathname.slice(1)), nutzer: decodeURIComponent(url.username), kennwort: decodeURIComponent(url.password) };
  } catch {
    return undefined;
  }
}

function zerlegeNormale(normaleAdresse) {
  const teile = zerlege(normaleAdresse) ?? unbrauchbar("ist nicht lesbar");
  if (teile.name === "") unbrauchbar("nennt keine Datenbank");
  if (teile.name === LASTDATENBANK) unbrauchbar(`nennt selbst ${LASTDATENBANK}`);
  return teile;
}

export function leseLastdatenbank(normaleAdresse) {
  const { url, nutzer, kennwort } = zerlegeNormale(normaleAdresse);
  const { hostname: rechner, port, username, password } = url;
  const geheim = [rechner, nutzer, username, kennwort, password].filter((wert) => wert !== "").sort((einer, anderer) => anderer.length - einer.length);
  url.pathname = `/${LASTDATENBANK}`;
  return {
    adresse: url.href,
    zugang: { PGHOST: rechner, PGPORT: port || STANDARD_PORT, PGUSER: nutzer, PGPASSWORD: kennwort },
    ohneZugang: (text) => geheim.reduce((rest, wert) => rest.replaceAll(wert, GESCHWAERZT), text),
  };
}

export function adresseAmDienst({ amDienst, adresse, imLastmodus }) {
  const { url, name } = zerlege(amDienst) ?? {};
  if (!name) abbruch(GRUND_ADRESSE, "DATABASE_URL fehlt am Dienst hermes-staging oder ist keine lesbare Adresse mit Datenbanknamen. Bei Render die interne Adresse der Staging-Datenbank eintragen.");
  if (!imLastmodus && name !== LASTDATENBANK) return amDienst;
  const pfad = imLastmodus ? `/${LASTDATENBANK}` : zerlegeNormale(adresse).url.pathname;
  const instanz = datenbankId(amDienst);
  if (instanz === undefined || instanz !== datenbankId(adresse)) {
    abbruch("datenbank_instanz_verschieden", "DATABASE_URL am Dienst hermes-staging und STAGING_DATENBANK_URL nennen nicht dieselbe Postgres-Instanz bei Render. Die veraltete Adresse berichtigen.");
  }
  if (imLastmodus && name === LASTDATENBANK) return amDienst;
  url.pathname = pfad;
  return url.href;
}

export async function legeLastdatenbankNeuAn({ name, abfrage }) {
  if (name !== LASTDATENBANK) abbruch("loeschen_verboten", `Gelöscht und neu angelegt wird nur die Datenbank ${LASTDATENBANK}.`);
  await abfrage(`DROP DATABASE IF EXISTS ${LASTDATENBANK} WITH (FORCE)`);
  await abfrage(`CREATE DATABASE ${LASTDATENBANK}`);
}
