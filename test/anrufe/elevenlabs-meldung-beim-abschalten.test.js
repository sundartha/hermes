import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { gespraechGemeldet, signaturkopf, stelleMeldungZu } from "./elevenlabs-meldung-senden.js";
import { ZUSAMMENFASSUNG, folgenVon } from "./gespraech-nach-auflegen.js";
import { bisWartende } from "./vorspann-zwei-instanzen-hilfen.js";
import { auflegenAnBeidenInstanzen, mitZweiInstanzen } from "./zwei-instanzen-nach-auflegen.js";

const GRENZE = { timeout: 180_000 };
const ANRUF = "call_meldung_beim_abschalten";
const MIT_GEHEIMNIS = { ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS };
const BETRAG_SPEICHERN_ANHALTEN = "LOCK TABLE anruf_kosten IN SHARE MODE";
const ERGEBNIS_SQL = "SELECT auswertung, summary FROM call WHERE id = $1";

async function melde(instanz, callId) {
  const rohtext = JSON.stringify(gespraechGemeldet(callId));
  return (await stelleMeldungZu(instanz, rohtext, signaturkopf(rohtext))).status;
}

test("Wird Hermes abgeschaltet, während es ein gemeldetes Gespräch speichert, endet es erst, wenn das Ergebnis dasteht, mit einer einzigen Bewertung", GRENZE, (t) =>
  mitZweiInstanzen(t, async (server) => {
    const { instanzen, adresse, sql, modell, warte } = server;
    const [hermes, anderer] = instanzen;
    for (const instanz of instanzen) await instanz.hintergrund.anhalten();
    await auflegenAnBeidenInstanzen(server, [ANRUF]);
    const sperren = await sperrAenderungen(t, adresse);
    modell.halteFest(ANRUF);
    const beendet = once(hermes.child, "exit");

    await sql("BEGIN");
    await sql(BETRAG_SPEICHERN_ANHALTEN);
    const antwort = melde(hermes, ANRUF);
    await bisWartende(t, { sperren }, 1);
    hermes.child.kill("SIGTERM");
    await warte(() => hermes.stdout.includes("[shutdown] Signal SIGTERM"));
    await sql("COMMIT");
    assert.equal(await antwort, 200);
    await warte(() => modell.aufrufe(ANRUF).length > 0 || hermes.child.exitCode !== null);
    assert.equal(await melde(anderer, "call_unbekannt"), 200);
    modell.antworteWieder(ANRUF);
    modell.gibFrei();

    const [code] = await beendet;
    const { rows: [ergebnis] } = await sql(ERGEBNIS_SQL, [ANRUF]);
    const { meldungen } = await folgenVon(sql, ANRUF);
    assert.deepEqual(
      { code, ...ergebnis, bewertungen: modell.aufrufe(ANRUF).length, meldungen: meldungen.length },
      { code: 0, auswertung: "fertig", summary: ZUSAMMENFASSUNG, bewertungen: 1, meldungen: 1 },
    );
  }, [MIT_GEHEIMNIS, MIT_GEHEIMNIS]),
);
