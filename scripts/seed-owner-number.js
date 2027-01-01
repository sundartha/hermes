#!/usr/bin/env node
import { nummerndaten } from "../src/nummern/eingang.ts";
import { oeffneSpeicher } from "../src/store/eingang.js";
import { BOOTSTRAP_TENANT_ID } from "../src/begriffe/mandant.ts";
import { PROVIDER } from "../src/begriffe/nummern-vergabe.ts";

const ERSETZT_OPTION = "--ersetzt";
const RUECKBAU_OPTION = "--rueckbau";
const [, , e164, provider, option, alteE164] = process.argv;
const validProviders = Object.values(PROVIDER);
const mitErsatz = option === ERSETZT_OPTION;
const mitRueckbau = option === RUECKBAU_OPTION;
const aufrufOk = e164 && validProviders.includes(provider) && (option === undefined || ((mitErsatz || mitRueckbau) && alteE164));

if (!aufrufOk) {
  console.error(`Aufruf: node scripts/seed-owner-number.js <e164> <${validProviders.join("|")}> [${ERSETZT_OPTION}|${RUECKBAU_OPTION} <alte-e164>]`);
  console.error("Traegt eine bereits gekaufte Owner-Nummer als aktive Store-Nummer ein.");
  console.error(`Mit ${ERSETZT_OPTION} waehlt Hermes ab jetzt die neue statt der alten Nummer als Absender.`);
  console.error(`Mit ${RUECKBAU_OPTION} waehlt Hermes wieder die alte Nummer; die neue bleibt eingetragen.`);
  process.exit(1);
}

await oeffneSpeicher();
if (mitErsatz || mitRueckbau) {
  const aufgabe = mitErsatz ? nummerndaten.ersatzSpurEintragen : nummerndaten.ersatzSpurEntfernen;
  const ergebnis = await aufgabe({ e164, alteE164, tenantId: BOOTSTRAP_TENANT_ID, provider });
  if (!ergebnis.ok) {
    console.error(`[seed-owner-number] Abbruch (${ergebnis.fehler}): ${option} ${alteE164} mit ${e164} nicht moeglich, nichts geschrieben.`);
    process.exit(1);
  }
  if (mitRueckbau) {
    console.log(`[seed-owner-number] Rueckbau ok: ${alteE164} ist wieder die gewaehlte Absendernummer.`);
    process.exit(0);
  }
} else {
  await nummerndaten.seedBootstrapNumber(e164, BOOTSTRAP_TENANT_ID, provider);
}
console.log(`[seed-owner-number] Owner-Nummer (${provider}) eingetragen/bestaetigt (idempotent).`);
