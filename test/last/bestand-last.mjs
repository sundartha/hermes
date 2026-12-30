import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { fuelleBestand, leseInhalt } from "./bestand-fuellen.mjs";

const [, , beobachtungsDatei, auftragText, ...k6Argumente] = process.argv;
const { echterKunde, danach = [], bricht } = JSON.parse(auftragText);

const dateiAus = (name) => k6Argumente.find((argument) => argument.startsWith(`${name}=`)).slice(name.length + 1);
const docker = (...argumente) => spawnSync("docker", argumente, { encoding: "utf8" }).stdout;

function umgebungVon(hermes) {
  const container = JSON.parse(docker("inspect", ...docker("ps", "--quiet", "--no-trunc").split("\n").filter(Boolean)));
  const { Config } = container.find(({ Config: { Env } }) => Env.includes(`PORT=${new URL(hermes).port}`));
  return Object.fromEntries(Config.Env.map((eintrag) => eintrag.split(/=(.*)/s).slice(0, 2)));
}

function alsVerwaltung(rollenAdresse) {
  const adresse = new URL(rollenAdresse);
  adresse.username = "postgres";
  return adresse.href;
}

const { bestand, ziele, ersatz } = JSON.parse(readFileSync(dateiAus("LAST_KONFIG"), "utf8"));
const umgebung = umgebungVon(ziele[0]);
const datenbank = alsVerwaltung(umgebung.DATABASE_URL);
const mailversand = { eingerichtet: Boolean(umgebung.BREVO_API_KEY && umgebung.MAIL_FROM), anErsatz: umgebung.BREVO_API_BASE === ersatz };
const { gespraechMs, wartezeiten } = await (await abrufMitFrist(`${ersatz}/status`)).json();
const vorher = await mitVerbindung(datenbank, leseInhalt);
const beobachtung = { bestand, ersatzWerte: { gespraechMs, wartezeiten }, mailversand, vorher };
const halteFest = () => writeFileSync(beobachtungsDatei, JSON.stringify(beobachtung));
halteFest();

if (bricht) {
  const offen = createServer().listen(0, "127.0.0.1");
  await once(offen, "listening");
  process.kill(process.ppid, "SIGTERM");
  await once(offen, "close");
}
if (echterKunde) {
  const { kundinRuftAn } = await import("./nachbau-kundin.js");
  beobachtung.kunde = await kundinRuftAn({ hermes: ziele[0], ersatz, datenbank }, echterKunde);
  halteFest();
}
await mitVerbindung(datenbank, async (verbindung) => {
  const schonDa = echterKunde ? 1 : 0;
  await fuelleBestand(verbindung, { kundenAb: bestand.kundenAb + schonDa, kunden: bestand.kunden - schonDa, anrufe: bestand.anrufe });
  for (const anweisung of danach) await verbindung.query(anweisung);
});
writeFileSync(dateiAus("LAST_ERGEBNIS"), "{}");
