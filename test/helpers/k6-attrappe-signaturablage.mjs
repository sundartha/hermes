import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ANFRAGE_FRIST_MS = 10_000;
const FORMULAR = { "content-type": "application/x-www-form-urlencoded" };

const werte = Object.fromEntries(
  process.argv.flatMap((argument, stelle) =>
    process.argv[stelle - 1] === "-e" ? [argument.split(/=(.*)/s).slice(0, 2)] : [],
  ),
);
const text = readFileSync(werte.LAST_KONFIG, "utf8");
const konfiguration = JSON.parse(text);
const nummer = readdirSync(konfiguration.ablage).filter((name) => name.startsWith("konfiguration-")).length;
writeFileSync(join(konfiguration.ablage, `konfiguration-${nummer}.json`), text);

async function sende(webhook) {
  const antwort = await fetch(`${konfiguration.ziele[0]}/voice/status`, {
    method: "POST",
    headers: { ...FORMULAR, ...webhook.kopf },
    body: webhook.koerper,
    signal: AbortSignal.timeout(ANFRAGE_FRIST_MS),
  });
  return antwort.status;
}

if (konfiguration.sendeWebhooks && konfiguration.webhooks) {
  const status = { gueltig: await sende(konfiguration.webhooks.gueltig[0]), ungueltig: await sende(konfiguration.webhooks.ungueltig[0]) };
  writeFileSync(join(konfiguration.ablage, `status-${nummer}.json`), JSON.stringify(status));
}
const ergebnisse = konfiguration.ergebnisse;
writeFileSync(werte.LAST_ERGEBNIS, JSON.stringify(ergebnisse[Math.min(nummer, ergebnisse.length - 1)]));
