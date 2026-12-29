import assert from "node:assert/strict";
import { after, test } from "node:test";

import { KASSEN_AUFLISTEN } from "./bezahlseite-ablauf.js";
import { starteKaufOhneAnmeldung } from "./kauf-ohne-anmeldung-ablauf.js";
import { offeneKundenAblauf } from "./offene-kunden-ablauf.js";

const STUNDE_MS = 3_600_000;

const hermes = await starteKaufOhneAnmeldung({ after });
const { faelltAus, minutenVergehen, zeitVergeht } = offeneKundenAblauf(hermes);
const { kauft, mandantenZu, sql, stripeMeldetKauf } = hermes;

const vermerkteKunden = async () => (await sql("SELECT kunde FROM stripe_kunde_abgleich ORDER BY kunde")).rows.map(({ kunde }) => kunde);

test("Ein erledigter Kunde ist nach 23 Stunden noch vermerkt und nach gut 24 Stunden gelöscht, ein offener bleibt vermerkt und bekommt sein Konto, sobald Stripe wieder antwortet", { timeout: 120_000 }, async (t) => {
  const { kasse: erledigt } = await kauft("eintrag_erledigt");
  const { kasse: offen } = await kauft("eintrag_offen");
  assert.equal(await stripeMeldetKauf(erledigt), 200);
  const ausfall = await faelltAus(t, KASSEN_AUFLISTEN);
  await stripeMeldetKauf(offen);

  await zeitVergeht(23 * STUNDE_MS);
  await minutenVergehen(1);
  const nach23Stunden = await vermerkteKunden();
  await zeitVergeht(STUNDE_MS);
  await minutenVergehen(5);
  const nachEinemTag = await vermerkteKunden();
  await ausfall.beheben();
  await minutenVergehen(17);

  assert.deepEqual({ nach23Stunden, nachEinemTag }, { nach23Stunden: [erledigt.customer, offen.customer].sort(), nachEinemTag: [offen.customer] });
  assert.deepEqual((await mandantenZu(offen.customer)).map(({ status }) => status), ["active"]);
});
