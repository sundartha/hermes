import pg from "pg";

import { AUSWERTUNG } from "../../src/begriffe/auswertung.ts";
import { abwarten } from "../../tools/deploy-weg/takt.mjs";
import { festerGrund, leseJeMandant, mitDatenbank } from "./bestand-datenbank.mjs";
import { leseErsatzStatus, mitDatenbankAbhilfe } from "./vorab.mjs";

const MINUTE_MS = 60_000;
const OBERGRENZE_MIN = 45;
const NACHSCHAU_TAKTE = Object.freeze({
  taktMs: MINUTE_MS,
  schutzgrenzeMs: OBERGRENZE_MIN * MINUTE_MS,
});
const LAUFEND = "active";

const BEGINN_SQL = "SELECT now()::text AS beginn";
const KONTEN_SQL = "SELECT email, tenant_id FROM account WHERE email = ANY($1)";
const anrufeSeitSql = (beginn) =>
  `SELECT id, status, auswertung, result, objective_achieved FROM call WHERE started_at::timestamptz >= ${pg.escapeLiteral(beginn)}::timestamptz ORDER BY id`;

async function ladeErgebnisRegelSamtLokalerEnv() {
  const { pickTranscript } = await import("../../src/mcp/anruf-ergebnis.ts");
  const zielErreicht = (text) => (text === "true" || text === "false" ? text === "true" : text);
  return ({ id, status, auswertung, result, objective_achieved: ziel }) =>
    pickTranscript(id, {
      status,
      auswertung,
      result,
      objectiveAchieved: zielErreicht(ziel),
      transcript: [],
    }).result_pending;
}

async function leseBeginn({ abfrage }) {
  const { rows } = await abfrage(BEGINN_SQL);
  return rows[0].beginn;
}

async function leseAnrufe({ abfrage }, { emails, beginn }) {
  const { rows: konten } = await abfrage(KONTEN_SQL, [emails]);
  const mandanten = [...new Set(konten.map((konto) => konto.tenant_id))];
  const anrufe = await leseJeMandant(abfrage, mandanten, anrufeSeitSql(beginn));
  return { bekannt: new Set(konten.map(({ email }) => email)), anrufe: anrufe.flat() };
}

async function seheNach({ oeffneDatenbank, adresse }, gesucht) {
  try {
    const { bekannt, anrufe } = await mitDatenbank(oeffneDatenbank, adresse, (datenbank) =>
      leseAnrufe(datenbank, gesucht),
    );
    const kennungen = new Set(anrufe.map(({ id }) => id));
    const beendet = anrufe.filter(({ status }) => status !== LAUFEND);
    return {
      anrufe: anrufe.length,
      laufend: anrufe.filter(({ status }) => status === LAUFEND).map(({ id }) => id),
      ohneErgebnis: beendet.filter(gesucht.ergebnisKommtNoch).map(({ id }) => id),
      ergebnisNichtMoeglich: beendet.filter(
        ({ auswertung }) => auswertung === AUSWERTUNG.NICHT_MOEGLICH,
      ).length,
      verschwunden: gesucht.gemeldeteAnrufe.filter((id) => !kennungen.has(id)),
      ohneKonto: gesucht.emails.filter((email) => !bekannt.has(email)),
    };
  } catch (fehler) {
    return { gescheitert: festerGrund(fehler).grund };
  }
}

const allesFertig = ({ laufend, ohneErgebnis }) =>
  laufend?.length === 0 && ohneErgebnis.length === 0;

async function warteAufEnde({ datenbank, uhr }, lauf) {
  const gesucht = { ...lauf, ergebnisKommtNoch: await ladeErgebnisRegelSamtLokalerEnv() };
  let stand;
  await abwarten({ uhr, ...NACHSCHAU_TAKTE }, async () => {
    stand = await seheNach(datenbank, gesucht);
    return allesFertig(stand) ? true : undefined;
  });
  return stand;
}

const mitZahl = (satz, namen) =>
  namen.length === 0 ? undefined : `${satz}: ${namen.length} (${namen.join(", ")})`;

function gruendeDerNachschau(stand) {
  const { gescheitert, anrufe, laufend, ohneErgebnis, verschwunden, ohneKonto } = stand;
  if (gescheitert !== undefined)
    return [`Die letzte Nachschau in der Datenbank ist gescheitert (${gescheitert})`];
  return [
    mitZahl(
      `Anrufe, die ${OBERGRENZE_MIN} Minuten nach der Last noch auf „laufend“ stehen`,
      laufend,
    ),
    mitZahl(
      `Beendete Anrufe, auf deren Ergebnis der Kunde ${OBERGRENZE_MIN} Minuten nach der Last noch wartet`,
      ohneErgebnis,
    ),
    mitZahl("Anrufe, die der Kunde bestätigt bekam, die Hermes aber nicht kennt", verschwunden),
    mitZahl("Kunden des Laufs ohne Konto in Hermes", ohneKonto),
    anrufe === 0 ? "Nichts geprüft: Hermes kennt keinen Anruf aus diesem Lauf" : undefined,
  ];
}

function grundDesZaehlers(gescheiterteAuflegebefehle) {
  if (gescheiterteAuflegebefehle > 0) return undefined;
  const befund =
    gescheiterteAuflegebefehle === 0
      ? "ließ keinen Auflegebefehl scheitern"
      : "nennt die Zahl gescheiterter Auflegebefehle nicht";
  return `Nichts geprüft: Der Ersatz-Server ${befund}`;
}

function berichte(aufraeumen, gruende) {
  const { kunden, anrufe, ergebnisNichtMoeglich, gescheiterteAuflegebefehle, gewartetMinuten } =
    aufraeumen;
  const zahlen = [
    `Kunden: ${kunden}`,
    `Anrufe in Hermes: ${anrufe ?? "nicht lesbar"}`,
    `Anrufe ohne mögliches Ergebnis: ${ergebnisNichtMoeglich ?? "nicht lesbar"}`,
    `gescheiterte Auflegebefehle: ${gescheiterteAuflegebefehle ?? "nicht genannt"}`,
    `nach der Last gewartet: ${gewartetMinuten} Minuten`,
  ].join(", ");
  const befunde =
    gruende.length === 0
      ? ["Alle Anrufe sind beendet, auf kein Ergebnis wartet noch ein Kunde."]
      : gruende;
  return ["## Aufräumen", zahlen, befunde.map((befund) => `- ${befund}`).join("\n")].join("\n\n");
}

export async function mitNachschau(lastlauf, { abfrage, ersatz, datenbank, uhr }) {
  const beginn = await mitDatenbankAbhilfe(() =>
    mitDatenbank(datenbank.oeffneDatenbank, datenbank.adresse, leseBeginn),
  );
  const { kundenBelege, ...ergebnis } = await lastlauf();
  const lastEnde = uhr.jetzt();
  const emails = [...new Set(kundenBelege.map(({ kunde }) => kunde))];
  const gemeldeteAnrufe = kundenBelege.map(({ anruf }) => anruf).filter((id) => id !== undefined);
  const stand =
    emails.length === 0
      ? undefined
      : await warteAufEnde({ datenbank, uhr }, { emails, gemeldeteAnrufe, beginn });
  const gewartetMinuten = Math.round((uhr.jetzt() - lastEnde) / MINUTE_MS);
  const { gescheiterteAuflegebefehle } = await leseErsatzStatus({ abfrage, ersatz }).catch(
    () => ({}),
  );
  const gruende = [
    ...(stand === undefined
      ? ["Nichts geprüft: Kein Kunde kam bis zu einem Anruf"]
      : gruendeDerNachschau(stand)),
    grundDesZaehlers(gescheiterteAuflegebefehle),
  ].filter((grund) => grund !== undefined);
  const aufraeumen = {
    kunden: emails.length,
    anrufe: stand === undefined ? 0 : stand.anrufe,
    ergebnisNichtMoeglich: stand === undefined ? 0 : stand.ergebnisNichtMoeglich,
    gescheiterteAuflegebefehle,
    gewartetMinuten,
  };
  return {
    ergebnis: { ...ergebnis, aufraeumen },
    urteil: { gruen: gruende.length === 0, gruende },
    aufraeumBericht: berichte(aufraeumen, gruende),
  };
}
