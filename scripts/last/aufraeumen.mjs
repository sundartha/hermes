import pg from "pg";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { AUSWERTUNG } from "../../src/begriffe/auswertung.ts";
import { voiceMinutesOf } from "../../src/billing/metering.ts";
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
const BELEGT_OHNE_LAUFENDEN_ANRUF_SQL = `SELECT DISTINCT call_id FROM leitungsplatz
  WHERE tenant_id = current_setting('app.current_tenant') AND ablauf_um > now()
    AND NOT EXISTS (SELECT 1 FROM call WHERE call.id = call_id AND status = ${pg.escapeLiteral(LAUFEND)})
  ORDER BY call_id`;
const anrufeUndMinutenSeitSql = (beginn) => {
  const ab = `${pg.escapeLiteral(beginn)}::timestamptz`;
  return `WITH gebucht AS (
    SELECT call_id, sum(quantity) AS minuten, bool_or(occurred_at::timestamptz >= ${ab}) AS im_lauf
    FROM usage_event WHERE kind = ${pg.escapeLiteral(USAGE_EVENT_KIND.VOICE_MINUTE)} GROUP BY call_id)
  SELECT call.id, status, auswertung, result, objective_achieved, answered_at, ended_at,
    call.started_at::timestamptz >= ${ab} AS im_lauf, gebucht.call_id AS beleg_anruf, gebucht.minuten AS gebucht
  FROM call FULL JOIN gebucht ON gebucht.call_id = call.id
  WHERE call.started_at::timestamptz >= ${ab} OR gebucht.im_lauf ORDER BY call.id, gebucht.call_id`;
};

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

async function leseStand({ abfrage }, { emails, beginn }) {
  const { rows: konten } = await abfrage(KONTEN_SQL, [emails]);
  const kundeJeMandant = new Map(konten.map(({ tenant_id: mandant, email }) => [mandant, email]));
  const mandanten = [...kundeJeMandant.keys()];
  const jeMandant = await leseJeMandant(abfrage, mandanten, anrufeUndMinutenSeitSql(beginn));
  const plaetze = await leseJeMandant(abfrage, mandanten, BELEGT_OHNE_LAUFENDEN_ANRUF_SQL);
  return {
    bekannt: new Set(konten.map(({ email }) => email)),
    anrufe: jeMandant.flat().filter((zeile) => zeile.im_lauf),
    abweichungen: jeMandant.flatMap((zeilen, stelle) =>
      minutenAbweichung(kundeJeMandant.get(mandanten[stelle]), zeilen),
    ),
    belegt: plaetze.flat().map((platz) => platz.call_id),
  };
}

function minutenAbweichung(kunde, zeilen) {
  const anrufe = zeilen
    .map((zeile) => ({
      anruf: zeile.id ?? zeile.beleg_anruf ?? "ohne Kennung",
      gebucht: Number(zeile.gebucht ?? 0),
      erwartet: Math.max(
        0,
        voiceMinutesOf({ answeredAt: zeile.answered_at, endedAt: zeile.ended_at }),
      ),
    }))
    .filter(({ gebucht, erwartet }) => gebucht !== erwartet)
    .map(
      ({ anruf, gebucht, erwartet }) =>
        `Anruf ${anruf} gebucht ${gebucht}, erwartet ${erwartet}, Unterschied ${gebucht - erwartet}`,
    );
  return anrufe.length === 0 ? [] : [`${kunde}: ${anrufe.join("; ")}`];
}

async function seheNach({ oeffneDatenbank, adresse }, gesucht) {
  try {
    const { bekannt, anrufe, abweichungen, belegt } = await mitDatenbank(
      oeffneDatenbank,
      adresse,
      (datenbank) => leseStand(datenbank, gesucht),
    );
    const kennungen = new Set(anrufe.map(({ id }) => id));
    const beendet = anrufe.filter(({ status }) => status !== LAUFEND);
    return {
      anrufe: anrufe.length,
      laufend: anrufe.filter(({ status }) => status === LAUFEND).map(({ id }) => id),
      ohneErgebnis: beendet.filter(gesucht.ergebnisKommtNoch).map(({ id }) => id),
      belegt,
      abweichungen,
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

const allesFertig = ({ gescheitert, laufend, ohneErgebnis, belegt, abweichungen }) =>
  gescheitert === undefined &&
  [laufend, ohneErgebnis, belegt, abweichungen].every((maengel) => maengel.length === 0);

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
  const { gescheitert, anrufe, laufend, ohneErgebnis, belegt, abweichungen } = stand;
  const { verschwunden, ohneKonto } = stand;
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
    mitZahl(
      `Nicht mehr laufende Anrufe, die ${OBERGRENZE_MIN} Minuten nach der Last noch einen Leitungsplatz belegen`,
      belegt,
    ),
    mitZahl("Kunden, deren gebuchte Minuten nicht zu ihren Gesprächen passen", abweichungen),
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
      ? [
          "Alle Anrufe sind beendet, auf kein Ergebnis wartet noch ein Kunde, kein beendeter Anruf belegt noch einen Leitungsplatz, und die gebuchten Minuten passen zu den Gesprächen.",
        ]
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
