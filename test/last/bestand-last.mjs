import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";

const KUNDEN = 1000;
const ANRUFE_JE_KUNDE = 50;
const ISO_JETZT = `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const MANDANTEN_SQL = `INSERT INTO tenant (id, status, idp_subject, country) SELECT 'bestand-' || n, 'active', 'bestand-' || n, 'US' FROM generate_series($1::int, $2::int) n`;
const KONTEN_SQL = `INSERT INTO account (sub, email, tenant_id) SELECT 'bestand-' || n, 'k6-bestand-' || n || '@last.invalid', 'bestand-' || n FROM generate_series($1::int, $2::int) n`;
const ANRUFE_SQL = `WITH neu AS (
    INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, billed_at)
    SELECT tenant_id || '-anruf-' || m, tenant_id, tenant_id || '-anruf-' || m, 'outbound', 'completed', ${ISO_JETZT}, ${ISO_JETZT}, ${ISO_JETZT}
    FROM account CROSS JOIN generate_series(1, $1::int) m
    WHERE m > (SELECT count(*) FROM call vorhanden WHERE vorhanden.tenant_id = account.tenant_id)
    RETURNING id, tenant_id)
  INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd) SELECT id, tenant_id, 1, 1, 1 FROM neu`;

const [, , beobachtungsDatei, auftragText, ...k6Argumente] = process.argv;
const { echterKunde, danach = [], bricht } = JSON.parse(auftragText);

const dateiAus = (name) => k6Argumente.find((argument) => argument.startsWith(`${name}=`)).slice(name.length + 1);
const docker = (...argumente) => spawnSync("docker", argumente, { encoding: "utf8" }).stdout;

function datenbankVon(hermes) {
  const container = JSON.parse(docker("inspect", ...docker("ps", "--quiet", "--no-trunc").split("\n").filter(Boolean)));
  const { Config } = container.find(({ Config: { Env } }) => Env.includes(`PORT=${new URL(hermes).port}`));
  const adresse = new URL(Config.Env.find((eintrag) => eintrag.startsWith("DATABASE_URL=")).slice("DATABASE_URL=".length));
  adresse.username = "postgres";
  return adresse.href;
}

const { bestand, ziele, ersatz } = JSON.parse(readFileSync(dateiAus("LAST_KONFIG"), "utf8"));
const datenbank = datenbankVon(ziele[0]);
const { gespraechMs, wartezeiten } = await (await abrufMitFrist(`${ersatz}/status`)).json();
const beobachtung = { bestand, ersatzWerte: { gespraechMs, wartezeiten } };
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
  const grenzen = [echterKunde ? 1 : 0, KUNDEN - 1];
  await verbindung.query(MANDANTEN_SQL, grenzen);
  await verbindung.query(KONTEN_SQL, grenzen);
  await verbindung.query(ANRUFE_SQL, [ANRUFE_JE_KUNDE]);
  for (const anweisung of danach) await verbindung.query(anweisung);
});
writeFileSync(dateiAus("LAST_ERGEBNIS"), "{}");
