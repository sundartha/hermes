import { test } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import net from "node:net";
import pg from "pg";
import { echtWarten } from "../echt-warten.js";
import { POSTGRES_VARIABLE, echteDatenbank } from "./postgres-datenbank.js";
import {
  antwortetMit,
  mitGemeldetemDienst,
  quellenVon,
  wirdWahr,
} from "./lebenszeichen-hilfe.mjs";
import { pgStartUmgebung } from "./pg-start-umgebung.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;

const WARTESCHRITT_MS = 100;
const SCHNELLER_TAKT = { HERZSCHLAG_TAKT_MS: "20" };
const LANGE_FRIST = { HERZSCHLAG_FRIST_MS: "60000" };
const KURZE_FRIST = { HERZSCHLAG_FRIST_MS: "200" };

const WEITERE_TAKTE = 10;
const GEHALTENE_PRUEFVERBINDUNGEN_JE_TAKT = 1;

const DURCHLASSEN = "durchlassen";
const SCHWEIGEN = "schweigen";
const HALTEN = "halten";
const VERLANGSAMEN = "verlangsamen";
const MELDUNGEN_NACH_VERLANGSAMEN = 2;
const NACHRICHT_KOPF_BYTES = 5;
const NACHRICHT_SCHLUESSEL = "K";
const NACHRICHT_BEREIT = "Z";
const PID_ABSTAND_BYTES = 5;
const STARTNACHRICHT_LAENGE_BYTES = 4;
const NACHRICHT_ANFRAGE = "Q";

const SPERRE_AUFHEBEN = (datenbank) => `ALTER DATABASE ${datenbank} ALLOW_CONNECTIONS true`;
const SPERRE_SETZEN = (datenbank) => `ALTER DATABASE ${datenbank} ALLOW_CONNECTIONS false`;
const VERBINDUNGEN_DER_DATENBANK =
  "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = $1";
const VERBINDUNG_MIT_PID =
  "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = $1 AND pid = $2";

function zaehleAnfragen(client, weiche) {
  let rest = Buffer.alloc(0);
  let angemeldet = false;
  client.on("data", (teil) => {
    rest = Buffer.concat([rest, teil]);
    for (;;) {
      const kopf = angemeldet ? NACHRICHT_KOPF_BYTES : STARTNACHRICHT_LAENGE_BYTES;
      if (rest.length < kopf) return;
      const laenge = angemeldet ? rest.readUInt32BE(1) + 1 : rest.readUInt32BE(0);
      if (rest.length < laenge) return;
      if (angemeldet && String.fromCharCode(rest[0]) === NACHRICHT_ANFRAGE) {
        weiche.anfragen.push(laenge);
        weiche.ereignisse.emit("aenderung");
      }
      angemeldet = true;
      rest = rest.subarray(laenge);
    }
  });
}

async function sendeVerzoegert(client, nachricht) {
  await echtWarten(WARTESCHRITT_MS);
  if (!client.destroyed) client.write(nachricht);
}

function reicheBisBereit(dahinter, client, weiche) {
  let rest = Buffer.alloc(0);
  let pid = null;
  let gehalten = false;
  dahinter.on("data", (teil) => {
    if (gehalten) return;
    rest = Buffer.concat([rest, teil]);
    while (!gehalten && rest.length >= NACHRICHT_KOPF_BYTES) {
      const laenge = rest.readUInt32BE(1) + 1;
      if (rest.length < laenge) return;
      const art = String.fromCharCode(rest[0]);
      if (art === NACHRICHT_SCHLUESSEL) pid = rest.readUInt32BE(PID_ABSTAND_BYTES);
      client.write(rest.subarray(0, laenge));
      rest = rest.subarray(laenge);
      gehalten = art === NACHRICHT_BEREIT && pid !== null;
    }
    if (!gehalten) return;
    weiche.gehaltenePids.push(pid);
    weiche.ereignisse.emit("aenderung");
  });
}

async function starteWeiche(zielAdresse) {
  const ziel = new URL(zielAdresse);
  const weiche = {
    modus: DURCHLASSEN,
    angenommen: 0,
    schweigend: 0,
    geschlossen: 0,
    gehaltenePids: [],
    anfragen: [],
    ereignisse: new EventEmitter(),
  };
  const alle = new Set();
  const festgehalten = new Set();
  const merke = (socket) => {
    alle.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => alle.delete(socket));
  };
  const server = net.createServer((client) => {
    merke(client);
    weiche.angenommen += 1;
    if (weiche.modus === SCHWEIGEN) weiche.schweigend += 1;
    weiche.ereignisse.emit("aenderung");
    client.on("close", () => {
      weiche.geschlossen += 1;
      weiche.ereignisse.emit("aenderung");
    });
    if (weiche.modus === SCHWEIGEN) {
      festgehalten.add(client);
      client.resume();
      return;
    }
    zaehleAnfragen(client, weiche);
    const dahinter = net.connect(Number(ziel.port), ziel.hostname);
    merke(dahinter);
    client.pipe(dahinter);
    client.on("close", () => dahinter.destroy());
    dahinter.on("close", () => client.destroy());
    if (weiche.modus === VERLANGSAMEN) {
      return void dahinter.on("data", (teil) => void sendeVerzoegert(client, teil));
    }
    if (weiche.modus !== HALTEN) return void dahinter.pipe(client);
    festgehalten.add(client);
    reicheBisBereit(dahinter, client, weiche);
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const adresse = new URL(zielAdresse);
  adresse.hostname = "127.0.0.1";
  adresse.port = String(server.address().port);
  return Object.assign(weiche, {
    adresse: adresse.href,
    stelleAuf(modus) {
      this.modus = modus;
    },
    lasseLos() {
      this.modus = DURCHLASSEN;
      for (const socket of festgehalten) socket.destroy();
    },
    async schliessen() {
      this.lasseLos();
      for (const socket of alle) socket.destroy();
      await new Promise((fertig) => server.close(fertig));
    },
  });
}

async function mitPgDienst(t, umgebung, pruefungen) {
  const db = await echteDatenbank(t);
  if (!db) return;
  const weiche = await starteWeiche(db.adresse);
  try {
    await mitGemeldetemDienst(
      { antworte: antwortetMit(HTTP_OK), umgebung: pgStartUmgebung(weiche.adresse, umgebung) },
      async (dienst, empfaenger) => {
        for (const { name, pruefe } of pruefungen) {
          await t.test(name, { timeout: ZEITGRENZE_MS }, async (fall) => {
            const lauf = { db, weiche, dienst, empfaenger };
            await meldetWieder(fall, lauf);
            try {
              await pruefe(fall, lauf);
            } finally {
              weiche.lasseLos();
            }
          });
        }
      },
    );
  } finally {
    await weiche.schliessen();
  }
}

async function mitVerwaltung(aktion) {
  const verwaltung = new pg.Client({ connectionString: process.env[POSTGRES_VARIABLE] });
  await verwaltung.connect();
  try {
    return await aktion(verwaltung);
  } finally {
    await verwaltung.end();
  }
}

const datenbankName = (db) => new URL(db.adresse).pathname.slice(1);

async function zaehle(verwaltung, anfrage) {
  const {
    rows: [{ anzahl }],
  } = await verwaltung.query(anfrage);
  return anzahl;
}

async function bis(t, { dienst, empfaenger, weiche }, bedingung) {
  await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse, weiche.ereignisse), bedingung);
}

async function meldetWieder(t, lauf, anzahl = 1) {
  const ziel = lauf.empfaenger.meldungen.length + anzahl;
  await bis(t, lauf, () => lauf.empfaenger.meldungen.length >= ziel);
}

async function bleibtStumm(t, lauf, { zaehler, vorlauf, weitere }) {
  const { empfaenger } = lauf;
  const nachVorlauf = zaehler() + vorlauf;
  await bis(t, lauf, () => zaehler() >= nachVorlauf);
  const gemeldet = empfaenger.meldungen.length;
  const nachWeiteren = zaehler() + weitere;
  await bis(t, lauf, () => zaehler() >= nachWeiteren);
  assert.equal(empfaenger.meldungen.length, gemeldet, "Hermes meldet sich gesund, obwohl die Datenbank nicht antwortet");
}

async function dienstLebt(dienst) {
  assert.equal(dienst.child.exitCode, null, "Lebenszeichen: der Dienst ist beendet");
  for (const wort of ["uncaughtException", "unhandledRejection"]) {
    assert.equal(dienst.stdout.includes(wort), false, `Lebenszeichen: ${wort} im Log`);
  }
}

async function toteDatenbank(t, lauf) {
  const { db, weiche, dienst } = lauf;
  const name = datenbankName(db);
  await mitVerwaltung(async (verwaltung) => {
    try {
      await verwaltung.query(SPERRE_SETZEN(name));
      await bleibtStumm(t, lauf, { zaehler: () => weiche.angenommen, vorlauf: 5, weitere: 10 });
      await dienstLebt(dienst);
    } finally {
      await verwaltung.query(SPERRE_AUFHEBEN(name));
    }
  });
}

async function langsameDatenbank(t, lauf) {
  const { weiche } = lauf;
  const vorher = weiche.angenommen;
  weiche.stelleAuf(VERLANGSAMEN);
  await bis(t, lauf, () => weiche.angenommen > vorher);
  await meldetWieder(t, lauf, MELDUNGEN_NACH_VERLANGSAMEN);
}

async function getrenntePruefverbindung(t, lauf) {
  const { db, weiche, dienst } = lauf;
  const gehaltenVorher = weiche.gehaltenePids.length;
  weiche.stelleAuf(HALTEN);
  await bis(t, lauf, () => weiche.gehaltenePids.length > gehaltenVorher);
  const pid = weiche.gehaltenePids.at(-1);
  const geschlossenVorher = weiche.geschlossen;
  weiche.stelleAuf(DURCHLASSEN);
  await mitVerwaltung(async (verwaltung) => {
    const sichtbar = await zaehle(verwaltung, { text: VERBINDUNG_MIT_PID, values: [datenbankName(db), pid] });
    assert.equal(sichtbar, 1, `die gehaltene Prüfverbindung ${pid} steht in der Datenbank`);
    await verwaltung.query("SELECT pg_terminate_backend($1)", [pid]);
  });
  await bis(t, lauf, () => weiche.geschlossen > geschlossenVorher);
  await meldetWieder(t, lauf);
  await dienstLebt(dienst);
}

async function verbindungenWachsenNicht(t, lauf) {
  await mitVerwaltung(async (verwaltung) => {
    const anfrage = { text: VERBINDUNGEN_DER_DATENBANK, values: [datenbankName(lauf.db)] };
    const vorher = await zaehle(verwaltung, anfrage);
    await meldetWieder(t, lauf, WEITERE_TAKTE);
    const nachher = await zaehle(verwaltung, anfrage);
    assert.ok(nachher <= vorher + GEHALTENE_PRUEFVERBINDUNGEN_JE_TAKT, `Verbindungen wachsen von ${vorher} auf ${nachher}`);
  });
}

test("Lebenszeichen bei einer Frist von 60 Sekunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitPgDienst(t, { ...SCHNELLER_TAKT, ...LANGE_FRIST }, [
    { name: "Mit toter Datenbank meldet sich Hermes nicht gesund und läuft weiter", pruefe: toteDatenbank },
    { name: "Mit einer langsamen Datenbank, die innerhalb der Frist antwortet, meldet sich Hermes gesund", pruefe: langsameDatenbank },
    { name: "Wird die Prüfverbindung getrennt, läuft Hermes weiter und meldet sich danach wieder", pruefe: getrenntePruefverbindung },
    { name: "Jede Prüfverbindung wird wieder geschlossen, die Zahl der Verbindungen wächst nicht", pruefe: verbindungenWachsenNicht },
  ]);
});

async function niemandNimmtAb(t, lauf) {
  const { weiche } = lauf;
  const vorher = weiche.schweigend;
  weiche.stelleAuf(SCHWEIGEN);
  await bis(t, lauf, () => weiche.schweigend > vorher);
  await bleibtStumm(t, lauf, { zaehler: () => weiche.geschlossen, vorlauf: 2, weitere: 3 });
}

async function abfrageBleibtOffen(t, lauf) {
  const { weiche, dienst } = lauf;
  const [gehalten, anfragen] = [weiche.gehaltenePids.length, weiche.anfragen.length];
  weiche.stelleAuf(HALTEN);
  await bis(t, lauf, () => weiche.gehaltenePids.length > gehalten && weiche.anfragen.length > anfragen);
  await bleibtStumm(t, lauf, { zaehler: () => weiche.geschlossen, vorlauf: 2, weitere: 3 });
  await dienstLebt(dienst);
}

test("Lebenszeichen bei einer Frist von 200 Millisekunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitPgDienst(t, { ...SCHNELLER_TAKT, ...KURZE_FRIST }, [
    { name: "Nimmt die Datenbank die Verbindung nie an, bricht Hermes jede Prüfung nach der Frist ab und meldet sich nicht gesund", pruefe: niemandNimmtAb },
    { name: "Beantwortet die Datenbank die Abfrage nie, bricht Hermes jede Prüfung nach der Frist ab und meldet sich nicht gesund", pruefe: abfrageBleibtOffen },
  ]);
});
