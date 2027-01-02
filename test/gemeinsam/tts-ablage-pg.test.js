import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import pg from "pg";
import test from "node:test";

import { POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { pgStartUmgebung } from "./pg-start-umgebung.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";
import { postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const TTL_MS = 600_000;
const TTL_S = 600;
const STORE_URL = new URL("../../src/store/eingang.ts", import.meta.url).href;
const SPRACHAGENT_URL = new URL("../../src/elevenlabs/registry.ts", import.meta.url).href;
const AUDIO = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02, 0x03]);
const AUDIO_BASE64 = AUDIO.toString("base64");
const TYP = "audio/mpeg";
const ZEILEN_SQL = "SELECT token_hash, content_type, bytes, expires_at > now() AS gueltig, extract(epoch FROM expires_at - now()) AS rest_s FROM tts_ablage WHERE token_hash = $1";
const ANZAHL_SQL = "SELECT count(*)::int AS anzahl FROM tts_ablage WHERE token_hash = ANY($1)";
const ABLAUFEN_SQL = "UPDATE tts_ablage SET expires_at = now() - interval '1 minute' WHERE token_hash = $1";
const ALTE_ZEILE_SQL = "INSERT INTO tts_ablage (token_hash, content_type, bytes, expires_at) VALUES ($1, 'audio/mpeg', '\\x00', now() - interval '1 minute')";

const KIND_SKRIPT = `
const speicher = await import(${JSON.stringify(STORE_URL)});
await speicher.oeffneSpeicher();
const { ladeSprachdienste } = await import(${JSON.stringify(SPRACHAGENT_URL)});
const { ttsAblage } = await ladeSprachdienste();
const befehl = JSON.parse(process.argv[1]);
const bytes = () => Buffer.from(befehl.base64, "base64");
if (befehl.aktion === "ablegen") {
  const freigabe = new Promise((fertig) => process.stdin.once("data", fertig));
  const audio = befehl.modus === "sofort"
    ? Promise.resolve(bytes())
    : freigabe.then(() => {
        if (befehl.modus === "scheitern") throw new Error("Synthese kaputt");
        return bytes();
      });
  try {
    const { fertig } = await ttsAblage.ablegen(befehl.token, { contentType: befehl.contentType, bytes: audio });
    console.log("reserviert");
    console.log("fertig " + (await fertig));
  } catch (fehler) {
    console.log("abgelehnt");
  }
} else {
  const audio = await ttsAblage.holen(befehl.token);
  const wert = audio && { base64: audio.bytes.toString("base64"), contentType: audio.contentType };
  console.log("ergebnis " + JSON.stringify(wert));
}
process.exit(0);
`;

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

function starteProzess(umgebung, befehl) {
  const kind = spawn(process.execPath, ["--input-type=module", "-e", KIND_SKRIPT, JSON.stringify({ base64: AUDIO_BASE64, contentType: TYP, ...befehl })], {
    env: { ...process.env, ...umgebung },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let aus = "";
  let fehlerAus = "";
  const wartende = [];
  const pruefeWartende = () => {
    for (const warte of [...wartende]) {
      const treffer = warte.muster.exec(aus);
      if (!treffer) continue;
      wartende.splice(wartende.indexOf(warte), 1);
      warte.fertig(treffer);
    }
  };
  kind.stdout.on("data", (stueck) => {
    aus += stueck;
    pruefeWartende();
  });
  kind.stderr.on("data", (stueck) => {
    fehlerAus += stueck;
  });
  const beendet = new Promise((fertig) => kind.on("close", fertig));
  return {
    wert: (muster) =>
      Promise.race([
        new Promise((fertig) => {
          const bereits = muster.exec(aus);
          if (bereits) fertig(bereits);
          else wartende.push({ muster, fertig });
        }),
        beendet.then(() => {
          const bereits = muster.exec(aus);
          return bereits ? bereits : Promise.reject(new Error(`Prozess endete ohne ${muster}: ${aus} ${fehlerAus}`));
        }),
      ]),
    freigeben: () => kind.stdin.write("frei\n"),
    abbrechen: () => kind.kill(),
    beendet,
    ausgabe: () => aus,
  };
}

const HOLEN_ERGEBNIS = /ergebnis (null|\{.*?\})\n/;
const lies = (treffer) => (treffer[1] === "null" ? null : JSON.parse(treffer[1]));

const hashVon = (token) => createHash("sha256").update(token).digest("hex");

async function mitAblage(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const umgebung = pgStartUmgebung(db.adresse, { ELEVENLABS_TTS_TOKEN_TTL_MS: String(TTL_MS) });
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const prozesse = [];
  const starte = (befehl) => {
    const prozess = starteProzess(umgebung, befehl);
    prozesse.push(prozess);
    return prozess;
  };
  const holen = async (token) => lies(await starte({ aktion: "holen", token }).wert(HOLEN_ERGEBNIS));
  const anzahl = async (...token) => {
    const { rows } = await sql(ANZAHL_SQL, [token.map(hashVon)]);
    return rows[0].anzahl;
  };
  const ablegen = (token, modus = "sofort") => starte({ aktion: "ablegen", token, modus });
  try {
    await holen("anlauf-token");
    return await lauf({ adresse: db.adresse, starte, sql, anzahl, holen, ablegen });
  } finally {
    for (const prozess of prozesse) prozess.abbrechen();
    await verwaltung.end();
  }
}

const faelle = [];
const fall = (name, pruefe) => faelle.push({ name, pruefe });

fall("in der Tabelle steht nur der SHA-256 des Tokens, nie der Token, und die Gueltigkeit folgt tokenTtlMs", async (_t, { ablegen, sql }) => {
  await ablegen("geheimer-token-zwei").beendet;
  const { rows } = await sql(ZEILEN_SQL, [hashVon("geheimer-token-zwei")]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, hashVon("geheimer-token-zwei"));
  assert.equal(rows[0].content_type, TYP);
  assert.deepEqual(rows[0].bytes, AUDIO);
  assert.ok(!JSON.stringify(rows[0]).includes("geheimer-token-zwei"));
  assert.ok(rows[0].rest_s <= TTL_S && rows[0].rest_s > TTL_S - 30, `Restzeit ${rows[0].rest_s}`);
});

fall("vier gleichzeitige Abrufe aus vier Prozessen liefern genau einmal den Satz", async (_t, { ablegen, holen }) => {
  await ablegen("token-vier").beendet;
  const ergebnisse = await Promise.all([1, 2, 3, 4].map(() => holen("token-vier")));
  assert.equal(ergebnisse.filter((audio) => audio !== null).length, 1);
});

fall("nach Ablauf liefert der Abruf nichts, die Zeile samt Bytes ist entfernt, ein unabgelaufener Satz bleibt abrufbar", async (_t, { ablegen, holen, sql, anzahl }) => {
  await ablegen("token-fuenf-alt").beendet;
  await ablegen("token-fuenf-neu").beendet;
  await sql(ABLAUFEN_SQL, [hashVon("token-fuenf-alt")]);
  await sql(ALTE_ZEILE_SQL, [hashVon("fremde-alte-zeile")]);
  assert.deepEqual(await holen("token-fuenf-neu"), { base64: AUDIO_BASE64, contentType: TYP });
  assert.equal(await anzahl("token-fuenf-alt", "fremde-alte-zeile"), 0, "abgelaufene Zeilen sind geloescht");
  await ablegen("token-fuenf-zwei").beendet;
  await sql(ABLAUFEN_SQL, [hashVon("token-fuenf-zwei")]);
  assert.equal(await holen("token-fuenf-zwei"), null);
  assert.equal(await anzahl("token-fuenf-zwei"), 0);
});

async function sperreTabelle(sql) {
  await sql("BEGIN");
  await sql("LOCK TABLE tts_ablage IN ACCESS EXCLUSIVE MODE");
}

async function abrufDerSchonEinmalLeerAusging(t, { adresse, starte, sql }, token) {
  const sperren = await sperrAenderungen(t, adresse);
  const abruf = starte({ aktion: "holen", token });
  let beendet = false;
  void abruf.beendet.then(() => {
    beendet = true;
  });
  const fragtOderEndet = async () => {
    if (beendet) return "endet";
    return (await sperren.lesen()).sitzungen.some((sitzung) => sitzung.wartet) && "fragt";
  };
  const naechsterSchritt = async () => {
    await sperreTabelle(sql);
    const schritt = await warteBis(t, { quellen: [sperren] }, fragtOderEndet);
    await sql("COMMIT");
    return schritt;
  };
  const schritte = [await naechsterSchritt(), await naechsterSchritt()];
  assert.deepEqual(schritte, ["fragt", "fragt"], `Der Abruf endete, statt auf den Satz zu warten: ${abruf.ausgabe()}`);
  return { abruf, naechsterSchritt };
}

fall("ein Abruf vor dem Fuellen wartet auf die Bytes und bekommt sie dann", async (t, { adresse, starte, ablegen, sql }) => {
  const a = ablegen("token-sechs", "warten");
  await a.wert(/reserviert/);
  const { rows } = await sql(ZEILEN_SQL, [hashVon("token-sechs")]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].bytes, null);
  const { abruf } = await abrufDerSchonEinmalLeerAusging(t, { adresse, starte, sql }, "token-sechs");
  const ergebnis = abruf.wert(HOLEN_ERGEBNIS);
  a.freigeben();
  await a.beendet;
  assert.deepEqual(lies(await ergebnis), { base64: AUDIO_BASE64, contentType: TYP });
});

fall("scheitert die Synthese nach dem Reservieren, endet der wartende Abruf sofort ohne Satz und die Zeile ist gelöscht", async (t, { adresse, starte, ablegen, sql, anzahl }) => {
  const a = ablegen("token-sieben", "scheitern");
  await a.wert(/reserviert/);
  const { abruf, naechsterSchritt } = await abrufDerSchonEinmalLeerAusging(t, { adresse, starte, sql }, "token-sieben");
  const ergebnis = abruf.wert(HOLEN_ERGEBNIS);
  a.freigeben();
  await a.beendet;
  assert.match(a.ausgabe(), /fertig false/);
  assert.equal(await anzahl("token-sieben"), 0, "die Zeile ist mit dem Scheitern weg, nicht erst mit dem Ablauf");
  await naechsterSchritt();
  assert.equal(await naechsterSchritt(), "endet", "Der Abruf wartet weiter, obwohl die Zeile weg ist: Er darf danach hoechstens noch einmal fragen");
  assert.equal(lies(await ergebnis), null);
});

fall("kommt der Satz erst nach dem Ablauf, wird er nicht mehr abgelegt", async (_t, { ablegen, holen, sql }) => {
  const a = ablegen("token-acht", "warten");
  await a.wert(/reserviert/);
  await sql(ABLAUFEN_SQL, [hashVon("token-acht")]);
  a.freigeben();
  await a.beendet;
  assert.match(a.ausgabe(), /fertig false/);
  assert.equal(await holen("token-acht"), null);
});

fall("ist die Datenbank nicht erreichbar, scheitert das Ablegen und der Abruf endet ohne Satz", async (_t, { starte, sql, ablegen }) => {
  await sperreTabelle(sql);
  try {
    const abgelegt = ablegen("token-neun");
    const geholt = starte({ aktion: "holen", token: "token-neun" });
    const [, abruf] = await Promise.all([abgelegt.wert(/abgelehnt/), geholt.wert(HOLEN_ERGEBNIS)]);
    assert.equal(lies(abruf), null);
    assert.doesNotMatch(abgelegt.ausgabe(), /reserviert/);
  } finally {
    await sql("COMMIT");
  }
});

fall("scheitert auch das Verwerfen, bleibt die Zeile bis zum Ablauf", async (_t, { sql, ablegen, anzahl }) => {
  const a = ablegen("token-zehn", "scheitern");
  await a.wert(/reserviert/);
  await sperreTabelle(sql);
  try {
    a.freigeben();
    await a.beendet;
  } finally {
    await sql("COMMIT");
  }
  assert.match(a.ausgabe(), /fertig false/);
  assert.equal(await anzahl("token-zehn"), 1);
});

test("TTS-Ablage: mehrere Prozesse teilen sich die Sätze über die Datenbank", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAblage(t, async (ablage) => {
    for (const { name, pruefe } of faelle) await t.test(name, { timeout: ZEITGRENZE_MS }, (unterfall) => pruefe(unterfall, ablage));
  });
});
