import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mailadresseVon, mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { halteBisZurFrist } from "../gemeinsam/nachbau.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { FEHLER_VON_STRIPE } from "./bezahlseite-ablauf.js";
import { EMAIL_UNGUELTIG, FEHLER_VON_WORKOS, KONTO_VORHANDEN, SUCHE_BEI_WORKOS, starteKaufOhneAnmeldung } from "./kauf-ohne-anmeldung-ablauf.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const WORKOS_FRIST_MS = 10_000;
const BERICHTIGEN = "/api/self-service/konto-email";
const BETREIBERWEG = "/api/admin/tenants";
const FREMDE_SEITE = "https://fremd.example";

const SCHON_BESTAETIGT = Object.freeze({ status: 409, koerper: { error: "email_confirmed" } });
const NICHT_BERICHTIGT = Object.freeze({ status: 502, koerper: { error: "email_change_failed" } });
const berichtigtAuf = (email) => ({ status: 200, koerper: { email } });
const richtig = (name) => mailadresseVon(`richtig.${name}`);

const {
  adresse, angemeldeterBesucher, hermesMitAnmeldung, kauftUndKehrtZurueck, kontenZu, kundenbereich, legeWorkosNutzerAn, liesBeiStripe,
  kehrtZurueck, meldetSichAn, nachbau, sql, workos,
} = await starteKaufOhneAnmeldung({ after });

async function berichtige(sitzung, email, { bei = adresse, origin } = {}) {
  const { status, body } = await request("POST", `${bei}${BERICHTIGEN}`, { cookie: sitzung, body: { email }, origin });
  return { status, koerper: JSON.parse(body) };
}

const statusVon = async (weg, cookie, bei = adresse) => (await request("GET", `${bei}${weg}`, { cookie })).status;

async function gekauft(name, angaben) {
  const kauf = await kauftUndKehrtZurueck(name, angaben);
  const { id } = await workos(`/external_id/${kauf.kasse.customer}`);
  return { ...kauf, kunde: kauf.kasse.customer, nutzer: id };
}

async function emailUeberall({ kunde, nutzer }) {
  const { rows } = await sql("SELECT email FROM account WHERE sub = $1", [nutzer]);
  const beiWorkos = await workos(`/${nutzer}`);
  const { data: [abo] } = await liesBeiStripe(`/v1/subscriptions?customer=${kunde}&status=all&expand[]=data.customer`);
  return { hermes: rows[0].email, workos: beiWorkos.email, bestaetigt: beiWorkos.email_verified, stripe: abo.customer.email };
}

const ueberall = (email, { bestaetigt = false } = {}) => ({ hermes: email, workos: email, bestaetigt, stripe: email });
const angabenZu = ({ accountEmail, emailBerichtigbar }) => ({ accountEmail, emailBerichtigbar });

test("Der Käufer hat sich bei der E-Mail vertippt: Er berichtigt sie zweimal, sie gilt bei Hermes, WorkOS und Stripe als unbestätigt, und mit der richtigen meldet er sich in seinem gekauften Konto an", async () => {
  const kauf = await gekauft("vertippt");
  const endgueltig = mailadresseVon("ganz.richtig.vertippt");
  assert.deepEqual(angabenZu(await kundenbereich(kauf.sitzung)), { accountEmail: mailadresseVon("vertippt"), emailBerichtigbar: true });

  assert.deepEqual(await berichtige(kauf.sitzung, ` ${richtig("vertippt").toUpperCase()} `), berichtigtAuf(richtig("vertippt")));
  assert.deepEqual(await emailUeberall(kauf), ueberall(richtig("vertippt")));
  assert.deepEqual(angabenZu(await kundenbereich(kauf.sitzung)), { accountEmail: richtig("vertippt"), emailBerichtigbar: true }, "er bleibt angemeldet und kann noch einmal berichtigen");
  assert.deepEqual(await berichtige(kauf.sitzung, endgueltig), berichtigtAuf(endgueltig));
  assert.deepEqual(await emailUeberall(kauf), ueberall(endgueltig));
  assert.equal((await kehrtZurueck(kauf)).status, 302, "die Rückkehr vom Bezahlen geht auch danach noch");

  const { subscription, ...bereich } = await kundenbereich(await meldetSichAn(endgueltig));
  assert.deepEqual({ ...angabenZu(bereich), tarif: subscription.planSlug }, { accountEmail: endgueltig, emailBerichtigbar: false, tarif: "starter" });
});

test("Beim Berichtigen erfährt WorkOS, dass die neue E-Mail nicht bestätigt ist, sonst könnte sich niemand auf die Bestätigung verlassen", async () => {
  const kauf = await gekauft("unbestaetigt");

  assert.deepEqual(await berichtige(kauf.sitzung, richtig("unbestaetigt")), berichtigtAuf(richtig("unbestaetigt")));

  const gesendet = await nachbau.anfragen({ methode: "PUT", pfad: `/user_management/users/${kauf.nutzer}` });
  assert.deepEqual(gesendet.map(({ inhalt }) => JSON.parse(inhalt)), [{ email: richtig("unbestaetigt"), email_verified: false }]);
});

test("Wem die vertippte E-Mail wirklich gehört, der bekommt nach der Berichtigung ein eigenes Konto und sieht das gekaufte Abo nicht, und der Käufer bleibt angemeldet", async () => {
  const kauf = await gekauft("gehoert_anderem");
  assert.deepEqual(await berichtige(kauf.sitzung, richtig("gehoert_anderem")), berichtigtAuf(richtig("gehoert_anderem")));

  const sitzungDesAnderen = await meldetSichAn(mailadresseVon("gehoert_anderem"));

  const [anderer] = await kontenZu(mailadresseVon("gehoert_anderem"));
  const [kaeufer] = await kontenZu(richtig("gehoert_anderem"));
  assert.notEqual(anderer.mandant, kaeufer.mandant);
  const { body } = await request("GET", `${adresse}/api/self-service/billing/status`, { cookie: sitzungDesAnderen });
  assert.equal(JSON.parse(body).planSlug, null, body);
  assert.equal((await kundenbereich(kauf.sitzung)).subscription.planSlug, "starter");
});

test("Auch solange die Zahlung noch offen ist, kann der Käufer seine E-Mail berichtigen", async () => {
  const kauf = await gekauft("zahlung_offen", { zahlungOffen: true });

  assert.deepEqual(await berichtige(kauf.sitzung, richtig("zahlung_offen")), berichtigtAuf(richtig("zahlung_offen")));
  assert.deepEqual(await emailUeberall(kauf), ueberall(richtig("zahlung_offen")));
});

for (const { wem, name, vorbereiten } of [
  { wem: "einem Nutzer, den nur WorkOS kennt", name: "vergeben_workos", vorbereiten: () => legeWorkosNutzerAn(mailadresseVon("inhaber.vergeben_workos")) },
  { wem: "einem Hermes-Konto, das WorkOS nicht kennt", name: "vergeben_hermes", vorbereiten: () => angemeldeterBesucher("inhaber.vergeben_hermes") },
  {
    wem: "inzwischen jemandem, den erst WorkOS beim Ändern bemerkt",
    name: "vergeben_spaet",
    vorbereiten: ({ nutzer }) => nachbau.bestelle({ methode: "PUT", pfad: `/user_management/users/${nutzer}`, status: 400, inhalt: JSON.stringify({ code: "email_not_available", message: "vergeben" }) }),
  },
]) {
  test(`Die neue E-Mail gehört ${wem}: 409 account_exists, und nichts ändert sich, danach geht eine freie Adresse`, async () => {
    const kauf = await gekauft(name);
    await vorbereiten(kauf);

    assert.deepEqual(await berichtige(kauf.sitzung, mailadresseVon(`inhaber.${name}`)), KONTO_VORHANDEN);
    assert.deepEqual(await emailUeberall(kauf), ueberall(mailadresseVon(name)));
    assert.deepEqual(await berichtige(kauf.sitzung, richtig(name)), berichtigtAuf(richtig(name)));
  });
}

test("Der Käufer hat sein Konto durch die erste Anmeldung bestätigt: Die E-Mail lässt sich hier nicht mehr ändern, und die Antwort verrät nicht, ob eine Adresse vergeben ist", async () => {
  const kauf = await gekauft("bestaetigt");
  await legeWorkosNutzerAn(mailadresseVon("inhaber.bestaetigt"));
  const sitzung = await meldetSichAn(mailadresseVon("bestaetigt"));

  assert.equal((await kundenbereich(sitzung)).emailBerichtigbar, false);
  assert.deepEqual(await berichtige(sitzung, richtig("bestaetigt")), SCHON_BESTAETIGT);
  assert.deepEqual(await berichtige(sitzung, mailadresseVon("inhaber.bestaetigt")), SCHON_BESTAETIGT);
  assert.deepEqual(await emailUeberall(kauf), ueberall(mailadresseVon("bestaetigt"), { bestaetigt: true }));
});

test("Ein Kunde hat sein Konto ohne Kauf registriert: Die E-Mail lässt sich hier nicht ändern", async () => {
  const { cookie } = await angemeldeterBesucher("registriert");

  assert.deepEqual(await berichtige(cookie, richtig("registriert")), SCHON_BESTAETIGT);
  assert.deepEqual((await kontenZu(mailadresseVon("registriert"))).map(({ mandant }) => mandant), [mandantVon("registriert")]);
});

test("Die E-Mail ist bei WorkOS schon bestätigt, Hermes weiß es aber noch nicht: 409 email_confirmed, und sie bleibt, wie sie ist", async () => {
  const kauf = await gekauft("nur_workos_weiss_es");
  await workos(`/${kauf.nutzer}`, { methode: "PUT", angaben: { email_verified: true } });

  assert.deepEqual(await berichtige(kauf.sitzung, richtig("nur_workos_weiss_es")), SCHON_BESTAETIGT);
  assert.deepEqual(await emailUeberall(kauf), ueberall(mailadresseVon("nur_workos_weiss_es"), { bestaetigt: true }));
});

for (const { fall, name, weg, stoerung } of [
  { fall: "sucht die neue E-Mail nicht", name: "suche_scheitert", weg: () => SUCHE_BEI_WORKOS, stoerung: FEHLER_VON_WORKOS },
  { fall: "ändert die E-Mail nicht", name: "aendern_scheitert", weg: ({ nutzer }) => ({ methode: "PUT", pfad: `/user_management/users/${nutzer}` }), stoerung: FEHLER_VON_WORKOS },
  {
    fall: "erlaubt das Ändern nicht",
    name: "aendern_verboten",
    weg: ({ nutzer }) => ({ methode: "PUT", pfad: `/user_management/users/${nutzer}` }),
    stoerung: { status: 400, inhalt: JSON.stringify({ code: "email_change_not_allowed", message: "nicht erlaubt" }) },
  },
]) {
  test(`WorkOS ${fall}: 502 email_change_failed, die alte E-Mail bleibt überall, und nach der Störung gelingt es`, async () => {
    const kauf = await gekauft(name);
    await nachbau.bestelle({ ...weg(kauf), ...stoerung });

    assert.deepEqual(await berichtige(kauf.sitzung, richtig(name)), NICHT_BERICHTIGT);
    assert.deepEqual(await emailUeberall(kauf), ueberall(mailadresseVon(name)));
    assert.deepEqual(await berichtige(kauf.sitzung, richtig(name)), berichtigtAuf(richtig(name)));
    assert.deepEqual(await emailUeberall(kauf), ueberall(richtig(name)));
  });
}

for (const { fall, name, weg, stoerung } of [
  { fall: "WorkOS ändert die E-Mail, seine Antwort geht aber verloren", name: "workos_verloren", weg: ({ nutzer }) => ({ methode: "PUT", pfad: `/user_management/users/${nutzer}` }), stoerung: { ...FEHLER_VON_WORKOS, wirkt: "sofort" } },
  { fall: "Stripe ändert die E-Mail nicht", name: "stripe_scheitert", weg: ({ kunde }) => ({ methode: "POST", pfad: `/v1/customers/${kunde}` }), stoerung: FEHLER_VON_STRIPE },
]) {
  test(`${fall}: 502 email_change_failed, und derselbe Aufruf noch einmal gelingt, weil die eigene, halb geänderte E-Mail nicht als vergeben gilt`, async () => {
    const kauf = await gekauft(name);
    await nachbau.bestelle({ ...weg(kauf), ...stoerung });

    assert.deepEqual(await berichtige(kauf.sitzung, richtig(name)), NICHT_BERICHTIGT);
    assert.deepEqual(await berichtige(kauf.sitzung, richtig(name)), berichtigtAuf(richtig(name)));
    assert.deepEqual(await emailUeberall(kauf), ueberall(richtig(name)));
  });
}

test("Der Käufer schickt keine gültige E-Mail: 400 email_invalid, und nichts ändert sich", async () => {
  const kauf = await gekauft("ungueltig");

  assert.deepEqual(await berichtige(kauf.sitzung, "richtig.kunde.de"), EMAIL_UNGUELTIG);
  assert.deepEqual(await emailUeberall(kauf), ueberall(mailadresseVon("ungueltig")));
});

test("Weder das Kauf-Cookie allein noch eine fremde Seite im Browser des Käufers kann die E-Mail ändern", async () => {
  const kauf = await gekauft("fremder_zugriff");

  assert.equal((await berichtige(kauf.browser.kaufCookie(), richtig("fremder_zugriff"))).status, 401);
  assert.equal((await berichtige(kauf.sitzung, richtig("fremder_zugriff"), { origin: FREMDE_SEITE })).status, 403);
  assert.deepEqual(await emailUeberall(kauf), ueberall(mailadresseVon("fremder_zugriff")));
});

test("Der Käufer berichtigt auf die Adresse eines Betreibers: Betreiberrechte hat erst, wer sich mit ihr anmeldet, und die Sitzung aus dem Kauf ist dann beendet", async () => {
  const bei = await hermesMitAnmeldung({ adminEmails: [richtig("betreiber")] });
  const { sitzung } = await gekauft("betreiber", { bei });

  assert.deepEqual(await berichtige(sitzung, richtig("betreiber"), { bei }), berichtigtAuf(richtig("betreiber")));

  assert.equal(await statusVon(BETREIBERWEG, sitzung, bei), 403);
  const betreiber = await meldetSichAn(richtig("betreiber"), bei);
  assert.equal(await statusVon(BETREIBERWEG, sitzung, bei), 401);
  assert.equal(await statusVon(BETREIBERWEG, betreiber, bei), 200);
});

test("WorkOS antwortet beim Ändern nicht: nach 10 Sekunden 502 email_change_failed, und die alte E-Mail bleibt überall", ZEITGRENZE, async (t) => {
  const kauf = await gekauft("workos_schweigt");

  const { antwort } = await halteBisZurFrist(t, nachbau, {
    weg: { methode: "PUT", pfad: `/user_management/users/${kauf.nutzer}` },
    fristMs: WORKOS_FRIST_MS,
    anfrage: () => berichtige(kauf.sitzung, richtig("workos_schweigt")),
  });

  assert.deepEqual(antwort, NICHT_BERICHTIGT);
  assert.deepEqual(await emailUeberall(kauf), ueberall(mailadresseVon("workos_schweigt")));
});
