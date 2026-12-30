import assert from "node:assert/strict";

import { entfernePostgresAenderungen, postgresAenderungen } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";
import { bezahleUeberStripe, HTTP_OK, KURZE_GESPRAECHE, meldeBeiHermesAn, meldeMcpClientAn, rufeAnBisErgebnis, warteAufNummer, zustand } from "./kundenweg-gegen-ersatz.js";

const KUNDIN = "kundin.abbild@last.invalid";
const OHNE_RUECKFRAGE = Object.freeze({ ...KURZE_GESPRAECHE, rueckfrageAnteil: 0 });

async function stelleGespraecheEin(ersatz) {
  const antwort = await abrufMitFrist(`${ersatz}/ersatz/einstellungen`, {
    method: "POST",
    headers: { "content-type": "application/json", ...ZUGANGS_KOPF },
    body: JSON.stringify(OHNE_RUECKFRAGE),
  });
  assert.equal(antwort.status, HTTP_OK, `der Ersatz-Server nimmt kurze Gespräche ohne Rückfrage an: ${await antwort.text()}`);
}

async function mitAenderungen(t, datenbank, arbeit) {
  process.env[POSTGRES_VARIABLE] = datenbank;
  const quelle = await postgresAenderungen(t, datenbank);
  try {
    return await arbeit({ quellen: [quelle] });
  } finally {
    await quelle.schliessen();
    await entfernePostgresAenderungen(datenbank);
  }
}

export async function kundinRuftAn({ hermes: hermesAdresse, ersatz: ersatzAdresse, datenbank }, email = KUNDIN) {
  const t = { signal: new AbortController().signal, after: () => undefined };
  const hermes = (pfad, optionen = {}) => abrufMitFrist(`${hermesAdresse}${pfad}`, { redirect: "manual", ...optionen });
  const ersatz = { url: ersatzAdresse, hole: (pfad, optionen = {}) => abrufMitFrist(`${ersatzAdresse}${pfad}`, optionen) };
  await stelleGespraecheEin(ersatzAdresse);
  const sitzung = await meldeBeiHermesAn(hermes, ersatz, email);
  const hatteNummer = Boolean((await zustand(hermes, sitzung))?.agent?.number);
  if (!hatteNummer) await bezahleUeberStripe(hermes, ersatz, sitzung);
  return mitAenderungen(t, datenbank, async (quellen) => {
    const { agent } = await warteAufNummer(t, quellen, { hermes, sitzung });
    const token = await meldeMcpClientAn(ersatz, email, `${hermesAdresse}/mcp`);
    const { callId } = await rufeAnBisErgebnis(t, quellen, { srv: { localUrl: hermesAdresse }, token });
    return { email, hatteNummer, nummer: agent.number, callId };
  });
}
