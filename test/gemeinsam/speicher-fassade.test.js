import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID, makePgTestStore, oeffneFassadeAufPglite } from "../pg-helpers.js";

const { speicher: store, db } = await oeffneFassadeAufPglite();

test("store.js re-exportiert die F2-Private-Number-API (sonst TypeError zur Laufzeit)", () => {
  assert.equal(
    typeof store.tenantPrivateNumber,
    "function",
    "tenantPrivateNumber fehlt in der Fassade",
  );
  assert.equal(typeof store.setPrivateNumber, "function", "setPrivateNumber fehlt in der Fassade");
});

test("store.js re-exportiert die Newsletter-Consent-API (sonst TypeError zur Laufzeit)", () => {
  assert.equal(
    typeof store.speicherBereiche(store).newsletter.tenantNewsletterConsent,
    "function",
    "tenantNewsletterConsent fehlt im Bereich newsletter",
  );
  assert.equal(
    typeof store.setNewsletterConsent,
    "function",
    "setNewsletterConsent fehlt in der Fassade",
  );
});

test("store.js re-exportiert die Newsletter-Recipients-API (sonst TypeError zur Laufzeit)", () => {
  for (const name of [
    "tenantNewsletterRecipients",
    "confirmedNewsletterRecipients",
    "dailyNewsletterConfirmMailCount",
    "addNewsletterRecipient",
    "removeNewsletterRecipient",
    "confirmNewsletterRecipientByToken",
    "unsubscribeNewsletterRecipientByToken",
  ]) {
    assert.equal(typeof store[name], "function", `${name} fehlt in der Fassade`);
  }
});

test("jeder Export von store.js ist im laufenden Speicher belegt", () => {
  const leer = Object.keys(store).filter((name) => store[name] === undefined);
  assert.deepEqual(leer, [], "diese Exporte von src/store.js sind undefined");
});

test("die Fassade liest Name, Land und eigene Nummer frisch aus der Kundenzeile, auch nach einer Aenderung direkt per SQL", async () => {
  await db.query(`UPDATE tenant SET owner_name = 'Grace Hopper', first_name = 'Grace', country = 'AT', private_number = '+4366412345678' WHERE id = $1`, [
    BOOTSTRAP_TENANT_ID,
  ]);
  const bereiche = store.speicherBereiche(store);

  assert.equal((await bereiche.mandant.tenantContext(BOOTSTRAP_TENANT_ID)).ownerName, "Grace Hopper");
  assert.deepEqual(await bereiche.mandantProfil.tenantGeo(BOOTSTRAP_TENANT_ID), { country: "AT" });
  assert.equal(await bereiche.konto.tenantPrivateNumber(BOOTSTRAP_TENANT_ID), "+4366412345678");
});

test("Zeichen der Sprachausgabe bucht der Speicher nur ueber den Plattformzaehler, ohne Nebenweg je Mandant oder Relay", async () => {
  const { store: pgSpeicher } = await makePgTestStore();
  const nebenwege = ["recordTenantTtsCharacters", "recordRelayTtsCharacters"];
  for (const [name, speicher] of [["Fassade", store], ["pg-Speicher", pgSpeicher]]) {
    assert.equal(typeof speicher.recordTtsCharacters, "function", `${name}: recordTtsCharacters fehlt`);
    assert.deepEqual(
      nebenwege.filter((weg) => weg in speicher),
      [],
      `${name}: diese Wege buchen Zeichen an der Plattformzaehlung vorbei`,
    );
  }
});
