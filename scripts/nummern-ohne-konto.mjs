#!/usr/bin/env node
import { PROVIDER } from "../src/begriffe/nummern-vergabe.ts";
import { config } from "../src/config.ts";
import { nummernOhneKonto } from "../src/nummern/eingang.ts";
import { numberProvisioning } from "../src/telephony/registry.ts";

const LOG_PREFIX = "[nummern-ohne-konto]";

function zeile(nummer, eigeneVerbindung) {
  const verbindung = nummer.connectionId === eigeneVerbindung ? "eigene Verbindung" : "andere Verbindung";
  return [nummer.e164 ?? "ohne Rufnummer", nummer.id, `gekauft ${nummer.gekauftAm ?? "unbekannt"}`, verbindung].join("  ");
}

async function listeAusgeben() {
  const eigeneVerbindung = config.telephony.telnyxConnectionId;
  if (!eigeneVerbindung) throw new Error("TELNYX_CONNECTION_ID fehlt: eigene und andere Verbindung sind nicht zu unterscheiden");
  const store = await import("../src/store/eingang.js");
  await store.oeffneSpeicher();
  const nummern = await nummernOhneKonto({
    bekannteNummern: store.speicherBereiche(store).nummernkauf.bekannteNummern,
    numberProvisioner: numberProvisioning(PROVIDER.TELNYX),
  });
  for (const nummer of nummern) console.log(zeile(nummer, eigeneVerbindung));
  console.log(`Nummern ohne Konto: ${nummern.length}`);
}

try {
  await listeAusgeben();
  process.exit(0);
} catch (err) {
  console.error(`${LOG_PREFIX} Fehler, keine Liste: ${err.message}`);
  process.exit(1);
}
