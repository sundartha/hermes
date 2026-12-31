import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mailadresseVon, mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { starteKaufOhneAnmeldung, WORKOS_NUTZER } from "./kauf-ohne-anmeldung-ablauf.js";

const ZEITGRENZE = { timeout: 120_000 };
const NUTZER_ANLEGEN = Object.freeze({ methode: "POST", pfad: WORKOS_NUTZER });
const NUTZER_ABGELEHNT = Object.freeze({ status: 400, inhalt: JSON.stringify({ code: "user_creation_error", message: "Could not create user." }) });

const { angemeldeterBesucher, kauft, kontenZu, legeWorkosNutzerAn, mandantenZu, meldetSichAn, nachbau, nummerBestelltFuer, sql, stripeMeldetAbo, stripeMeldetKauf, workos } =
  await starteKaufOhneAnmeldung({ after });
const { mitHermes, PREIS } = await import("../helpers/kauf-ohne-anmeldung.js");
const { ANLEGEN, kaufGemeldet, SUCHE_NACH_KENNUNG } = await import("../helpers/kauf-ohne-anmeldung-anbieter.js");
const { EMAIL, genauEinKonto, kaufe, KUNDE, mandantZu } = await import("../helpers/kauf-ohne-anmeldung-faelle.js");

const HTTP_OK = 200;

const kontenInhaber = async (hermes) => (await hermes.bestand()).konten.map(({ sub }) => sub);

const workosNutzerZu = async (name) => (await workos(`?${new URLSearchParams({ email: mailadresseVon(name) })}`)).data;

const auftraegeAnWorkos = async (name) =>
  (await nachbau.anfragen(NUTZER_ANLEGEN)).map(({ inhalt }) => JSON.parse(inhalt)).filter(({ email }) => email === mailadresseVon(name));

test("Hat der Käufer bei WorkOS schon einen Nutzer zu seinem Kauf, aber mit anderer E-Mail, bekommt dieser Nutzer das Konto und WorkOS keinen Auftrag zum Anlegen", async () => {
  const { kasse } = await kauft("andere_email");
  const vorhanden = await legeWorkosNutzerAn(mailadresseVon("privat.andere_email"), { external_id: kasse.customer });

  assert.equal(await stripeMeldetKauf(kasse), 200);

  const mandanten = await mandantenZu(kasse.customer);
  assert.deepEqual(
    mandanten.map((zeile) => [zeile.status, zeile.abo_zustand, zeile.stripe_subscription_id]),
    [["active", "aktiv", kasse.subscription]],
    "zum bezahlten Kauf gehört genau ein Mandant, und sein Abo ist aktiv",
  );
  const [mandant] = mandanten;
  assert.deepEqual(await kontenZu(mailadresseVon("andere_email")), [{ sub: vorhanden.id, mandant: mandant.id }], "das Konto gehört dem schon vorhandenen WorkOS-Nutzer");
  assert.ok(nummerBestelltFuer.includes(mandant.id), "seine Nummer ist bestellt");
  assert.deepEqual(await auftraegeAnWorkos("andere_email"), [], "WorkOS bekommt keinen Auftrag, einen zweiten Nutzer anzulegen");
});

test("Lehnt WorkOS das Anlegen ab, ohne dass es den Nutzer gibt, ist die Meldung angenommen, und es entsteht nichts", async () => {
  const { kasse } = await kauft("anlegen_abgelehnt");
  await nachbau.bestelle({ ...NUTZER_ANLEGEN, enthaelt: mailadresseVon("anlegen_abgelehnt"), ...NUTZER_ABGELEHNT });
  const bestelltVorher = [...nummerBestelltFuer];

  assert.equal(await stripeMeldetKauf(kasse), 200, "die Meldung ist gespeichert, Stripe muss sie nicht erneut zustellen");

  assert.equal((await auftraegeAnWorkos("anlegen_abgelehnt")).length, 1, "Ausgangslage: WorkOS hat das Anlegen abgelehnt");
  assert.deepEqual(
    { mandanten: await mandantenZu(kasse.customer), konten: await kontenZu(mailadresseVon("anlegen_abgelehnt")), beiWorkos: await workosNutzerZu("anlegen_abgelehnt") },
    { mandanten: [], konten: [], beiWorkos: [] },
  );
  assert.deepEqual(nummerBestelltFuer, bestelltVorher);
});

test("Ist der WorkOS-Nutzer des Käufers schon einem fremden Mandanten beigetreten und zahlt der Käufer mit anderer E-Mail, entsteht kein Mandant und das fremde Konto bleibt, wie es ist", async () => {
  const fremdeEmail = mailadresseVon("fremde_firma");
  await angemeldeterBesucher("fremde_firma");
  const { kasse } = await kauft("beigetreten");
  const kaeufer = await legeWorkosNutzerAn(fremdeEmail, { external_id: kasse.customer });
  await meldetSichAn(fremdeEmail);
  const alles = async () => ({
    fremdeKonten: await kontenZu(fremdeEmail),
    kontenDesKaeufers: await kontenZu(mailadresseVon("beigetreten")),
    mandanten: (await sql("SELECT * FROM tenant ORDER BY id")).rows,
    bestellt: [...nummerBestelltFuer],
  });
  const vorher = await alles();
  assert.ok(
    vorher.fremdeKonten.some(({ sub, mandant }) => sub === kaeufer.id && mandant === mandantVon("fremde_firma")),
    `Ausgangslage: der Nutzer des Käufers ist dem fremden Mandanten beigetreten, Konten: ${JSON.stringify(vorher.fremdeKonten)}`,
  );

  assert.deepEqual([await stripeMeldetKauf(kasse), await stripeMeldetAbo(kasse)], [200, 200]);

  assert.deepEqual(await alles(), vorher, "kein neuer Mandant, und das Konto im fremden Mandanten behält seine E-Mail");
});

test("Entsteht der WorkOS-Nutzer des Käufers, während Hermes nach ihm sucht, bekommt genau dieser Nutzer das Konto, ohne dass Hermes einen zweiten anlegt", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    const suche = hermes.anbieter.anhalten(SUCHE_NACH_KENNUNG, { nachAusfuehrung: true });
    const meldung = hermes.stripeMeldet(kaufGemeldet(kauf));
    await Promise.race([suche.angekommen, meldung]);
    const inzwischen = hermes.anbieter.workos.anlegen({ email: EMAIL, kennung: KUNDE });
    suche.weiter();

    assert.equal((await meldung).status, HTTP_OK);

    await genauEinKonto(hermes, kauf);
    assert.deepEqual(await kontenInhaber(hermes), [inzwischen.id], "das Konto gehört dem inzwischen angelegten Nutzer");
    assert.deepEqual(hermes.anbieter.angelegt, [], "Hermes gibt WorkOS keinen Auftrag zum Anlegen");
  });
});

test("Hängt WorkOS beim Anlegen für einen Käufer, bekommt ein anderer Käufer trotzdem sofort sein Konto, und der erste seines, sobald WorkOS antwortet", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const erster = kaufe(hermes);
    const anlegen = hermes.anbieter.anhalten(ANLEGEN);
    const ersteMeldung = hermes.stripeMeldet(kaufGemeldet(erster));
    await Promise.race([anlegen.angekommen, ersteMeldung]);

    const zweiter = hermes.anbieter.stripe.kaufAnlegen({ kunde: "cus_zweiter_kauf", preis: PREIS.starter, email: "zweite@kundin.de" });
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(zweiter))).status, HTTP_OK, "der zweite Kauf wartet nicht auf den ersten");
    const waehrendDesHaengens = await hermes.bestand();
    assert.equal(mandantZu(waehrendDesHaengens, "cus_zweiter_kauf").length, 1, "der zweite Käufer hat sein Konto, während der erste noch hängt");
    assert.equal(mandantZu(waehrendDesHaengens).length, 0, "Ausgangslage: der erste Kauf hängt noch");

    anlegen.weiter();
    assert.equal((await ersteMeldung).status, HTTP_OK);
    assert.equal(mandantZu(await hermes.bestand()).length, 1, "der erste Käufer hat sein Konto, sobald WorkOS antwortet");
  });
});
