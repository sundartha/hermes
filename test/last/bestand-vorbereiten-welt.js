import { fuehreBestandAus } from "../../scripts/last/bestand.mjs";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { baueStaging, stelleRenderNach, stelleUhr } from "./staging-welt.js";
import { UMGEBUNG } from "./staging-zugaenge.js";

const AUSGABE_DATEI = "/tmp/github-output-bestand-vorbereiten";

function leseTeile(texte) {
  const zeile = texte.join("").split("\n").find((eine) => eine.startsWith("teile="));
  return zeile === undefined ? undefined : JSON.parse(zeile.slice("teile=".length));
}

export async function starteVorbereiten(t, { umgebung = {}, ersatz = baueErsatz().abfrage, staging = {}, beiRender = {}, datenbank = {}, beiK6: beiAusgabe = () => {}, uhr = stelleUhr() } = {}) {
  const angefragt = [];
  const datenbankSchritte = [];
  const texte = [];
  const k6 = [];
  stelleRenderNach(t, angefragt, beiRender);
  const meldung = await fuehreBestandAus("vorbereiten", {
    umgebung: { ...UMGEBUNG, BESTAND: "S1", GITHUB_OUTPUT: AUSGABE_DATEI, ...umgebung },
    abfrage: baueStaging({ ersatz, angefragt, ...staging }),
    oeffneDatenbank: gestellterBestand({ notiere: (schritt) => datenbankSchritte.push(schritt), ...datenbank }),
    fuehreAus: async (_befehl, konfiguration) => k6.push(konfiguration),
    uhr,
    haengeAn: (_datei, text) => {
      texte.push(text);
      if (leseTeile([text]) !== undefined) beiAusgabe();
    },
    ausgabe: () => {},
  }).then(
    () => undefined,
    (fehler) => fehler.message,
  );
  return { meldung, k6, angefragt, datenbankSchritte, teile: leseTeile(texte) };
}
