import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mailadresseVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { PERIODE } from "../gemeinsam/stripe-bestand.js";
import { ZIEL } from "../helpers/rueckkehr-ziel.js";
import { ABOS_AUFLISTEN, FEHLER_VON_STRIPE, KASSEN_AUFLISTEN } from "./bezahlseite-ablauf.js";
import { FEHLER_VON_WORKOS, KEINE_ABOS, MERKMAL_OHNE_KONTO, starteKaufOhneAnmeldung, WORKOS_NUTZER } from "./kauf-ohne-anmeldung-ablauf.js";

const {
  aboWird, angemeldeterBesucher, kaufCookieFuer, kauft, kauftUndKehrtZurueck, kehrtZurueck, kontenZu, kundenbereich, legeKasseAn,
  legeWorkosNutzerAn, liesBeiStripe, mailsAn, mandantenZu, meldetAn, meldetNichtAn, nachbau, neuerBrowser, nummerBestelltFuer, stripeMeldetKauf,
} = await starteKaufOhneAnmeldung({ after });

const NICHT_ANGEMELDET = Object.freeze({ status: 401, sitzung: null });
const rueckkehrAdresse = (kasse) => `/api/self-service/billing/return?session_id=${kasse}&plan=starter`;
const angemeldetWurde = ({ status, sitzung }) => ({ status, sitzung });

async function siehtSeinAbo(sitzung, name) {
  const { accountEmail, subscription } = await kundenbereich(sitzung);
  assert.deepEqual({ accountEmail, tarif: subscription.planSlug, zustand: subscription.zustand }, { accountEmail: mailadresseVon(name), tarif: "starter", zustand: "aktiv" });
}

test("Der Käufer lädt die Rückkehr mehrfach, und Stripe meldet den Kauf dazwischen: Jedes Mal ist er angemeldet und sieht sein Abo, und es bleibt bei einem Konto, einer Willkommensmail und einer Nummer für ihn", async () => {
  const kauf = await kauft("laedt_mehrfach");

  const erste = await kehrtZurueck(kauf);
  const sitzungen = [meldetAn(erste), meldetAn(await kehrtZurueck(kauf))];
  assert.equal(await stripeMeldetKauf(kauf.kasse), 200);
  sitzungen.push(meldetAn(await kehrtZurueck(kauf)));

  for (const sitzung of sitzungen) await siehtSeinAbo(sitzung, "laedt_mehrfach");
  const [, ...schutz] = erste.setCookie.find((zeile) => zeile.startsWith(sitzungen[0])).split("; ");
  assert.deepEqual(schutz.filter((angabe) => !angabe.startsWith("Max-Age=")).sort(), ["HttpOnly", "Path=/", "SameSite=Lax", "Secure"], "die Sitzung ist geschützt");
  const [{ mandant }, ...weitere] = await kontenZu(mailadresseVon("laedt_mehrfach"));
  assert.deepEqual(weitere, [], "genau ein Konto");
  assert.ok(nummerBestelltFuer.includes(mandant), "seine Nummer ist bestellt");
  const betreffe = (await mailsAn("laedt_mehrfach")).map(({ betreff }) => betreff);
  assert.equal(betreffe.filter((betreff) => betreff.startsWith("Willkommen")).length, 1, `eine Willkommensmail, bekommen: ${betreffe}`);
});

for (const { womit, name, cookieAus } of [
  { womit: "ohne Kauf-Cookie", name: "fremd_ohne_cookie", cookieAus: () => null },
  { womit: "mit dem Kauf-Cookie einer anderen Kasse", name: "fremd_andere_kasse", cookieAus: async () => (await kauft("eigener_kauf_des_fremden")).browser.kaufCookie() },
  { womit: "mit gefälschter Unterschrift", name: "fremd_gefaelscht", cookieAus: ({ kasse }) => `__Host-kauf=${kasse.id}.gefaelscht` },
]) {
  test(`Ein anderer Browser öffnet die Rückkehr-Adresse ${womit}: 401 ohne Sitzung, vor und nach der Rückkehr des Käufers`, async () => {
    const kauf = await kauft(name);
    const fremder = neuerBrowser();
    const cookie = await cookieAus(kauf);
    if (cookie) fremder.setze(cookie);

    assert.deepEqual(angemeldetWurde(await fremder.folge(rueckkehrAdresse(kauf.kasse.id))), NICHT_ANGEMELDET);
    meldetAn(await kehrtZurueck(kauf));
    assert.deepEqual(angemeldetWurde(await fremder.folge(rueckkehrAdresse(kauf.kasse.id))), NICHT_ANGEMELDET);
  });
}

for (const { ausfall, name, vorher, stoerung } of [
  { ausfall: "WorkOS antwortet mit 500", name: "workos_gestoert", vorher: () => {}, stoerung: ({ customer }) => ({ methode: "GET", pfad: `${WORKOS_NUTZER}/external_id/${customer}`, ...FEHLER_VON_WORKOS }) },
  { ausfall: "Stripe zeigt die Kasse nicht", name: "kasse_nicht_lesbar", vorher: () => {}, stoerung: ({ id }) => ({ methode: "GET", pfad: `/v1/checkout/sessions/${id}`, ...FEHLER_VON_STRIPE }) },
  { ausfall: "Stripe listet die Kassen des Käufers mit ihrem Abo nicht auf", name: "kassen_nicht_lesbar", vorher: () => {}, stoerung: () => ({ ...KASSEN_AUFLISTEN, ...FEHLER_VON_STRIPE }) },
  { ausfall: "Stripe nennt die Abos nicht, obwohl der Kauf schon gemeldet ist", name: "abos_nicht_lesbar", vorher: stripeMeldetKauf, stoerung: () => ({ ...ABOS_AUFLISTEN, ...FEHLER_VON_STRIPE }) },
]) {
  test(`Bezahlt, aber ${ausfall}: Der Käufer erfährt ohne Anmeldung, dass es gleich weitergeht, statt neu kaufen zu sollen, und nach der Störung meldet erneutes Laden ihn an`, async () => {
    const kauf = await kauft(name);
    await vorher(kauf.kasse);
    await nachbau.bestelle(stoerung(kauf.kasse));

    meldetNichtAn(await kehrtZurueck(kauf), ZIEL.GLEICH, "während der Störung");

    await siehtSeinAbo(meldetAn(await kehrtZurueck(kauf)), name);
  });
}

async function kassenOhneAbo({ customer }) {
  const { data, ...liste } = await liesBeiStripe(`${KASSEN_AUFLISTEN.pfad}?customer=${customer}&status=complete`);
  return { ...KASSEN_AUFLISTEN, status: 200, inhalt: JSON.stringify({ ...liste, data: data.map((kasse) => ({ ...kasse, subscription: null })) }) };
}

for (const { wann, name, vorher, ohneAbo } of [
  { wann: "zum ersten Mal", name: "abo_noch_unbekannt", vorher: () => {}, ohneAbo: kassenOhneAbo },
  { wann: "und sein Konto gibt es schon", name: "abo_ploetzlich_unbekannt", vorher: async (kauf) => meldetAn(await kehrtZurueck(kauf)), ohneAbo: () => KEINE_ABOS },
]) {
  test(`Der Käufer kommt zurück, ${wann}, aber Stripe zeigt sein Abo gerade nicht: Er wird vertröstet und nicht angemeldet, und sobald Stripe es zeigt, meldet erneutes Laden ihn an`, async () => {
    const kauf = await kauft(name);
    await vorher(kauf);
    const ohneAbos = await nachbau.bestelle({ ...(await ohneAbo(kauf.kasse)), anzahl: "alle" });

    const antwort = await kehrtZurueck(kauf);
    await nachbau.nimmZurueck(ohneAbos);

    meldetNichtAn(antwort, ZIEL.GLEICH, "ohne erkennbares Abo");
    await siehtSeinAbo(meldetAn(await kehrtZurueck(kauf)), name);
  });
}

test("Die bezahlte E-Mail gehört inzwischen jemand anderem: Der Käufer bekommt keine Sitzung, sondern den Hinweis auf das vorhandene Konto", async () => {
  const kauf = await kauft("email_vergeben");
  await legeWorkosNutzerAn(mailadresseVon("email_vergeben"));

  meldetNichtAn(await kehrtZurueck(kauf), ZIEL.KONTO_VORHANDEN, "eine nur eingetippte E-Mail öffnet kein fremdes Konto");
  assert.deepEqual(await kontenZu(mailadresseVon("email_vergeben")), []);
});

test("Der Besucher öffnet die Rückkehr-Adresse, ohne bezahlt zu haben: Er erfährt, dass der Kauf fehlschlug, und bekommt keine Sitzung", async () => {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();

  meldetNichtAn(await browser.folge(rueckkehrAdresse(koerper.kasse)), ZIEL.FEHLGESCHLAGEN, "ohne Bezahlung");
});

test("Der Käufer hat schon ein Konto und öffnet die Rückkehr einer zweiten, unbezahlten Kasse: Sie meldet ihn nicht an, und es entsteht kein zweites Konto", async () => {
  const { kasse } = await kauftUndKehrtZurueck("zweite_unbezahlt");
  const zweite = await legeKasseAn(kasse.customer, MERKMAL_OHNE_KONTO);
  const browser = neuerBrowser();
  browser.setze(kaufCookieFuer(zweite.id));

  meldetNichtAn(await browser.folge(rueckkehrAdresse(zweite.id)), ZIEL.FEHLGESCHLAGEN, "die zweite Kasse ist nicht bezahlt");
  assert.equal((await mandantenZu(kasse.customer)).length, 1);
});

test("Die Zahlung läuft nach dem Abschluss noch: Der Käufer ist angemeldet und wird vertröstet, die Nummer kommt erst mit der Zahlung", async () => {
  await kauftUndKehrtZurueck("zahlung_laeuft", { zahlungOffen: true });

  const [{ mandant }] = await kontenZu(mailadresseVon("zahlung_laeuft"));
  assert.equal(nummerBestelltFuer.includes(mandant), false);
});

test("Ein angemeldeter Kunde kauft und kommt zurück: Er sieht den Erfolg und behält seine Sitzung, und ohne seine Anmeldung öffnet das Kauf-Cookie nichts", async () => {
  const browser = neuerBrowser();
  browser.setze((await angemeldeterBesucher("angemeldet_gekauft")).cookie);
  const { koerper } = await browser.oeffneKasse();
  const kasse = await nachbau.bezahleKasse({ kasse: koerper.kasse, email: mailadresseVon("angemeldet_gekauft") });

  meldetNichtAn(await kehrtZurueck({ browser, kasse }), ZIEL.FERTIG, "er behält seine Sitzung und bekommt keine zweite");
  browser.verliertAnmeldung();
  assert.deepEqual(angemeldetWurde(await kehrtZurueck({ browser, kasse })), NICHT_ANGEMELDET);
});

test("Der Käufer hat sich vor der Rückkehr im selben Browser mit einem anderen Konto angemeldet: Die Rückkehr meldet ihn in dem Konto an, für das er bezahlt hat", async () => {
  const kauf = await kauft("bezahlt_neben_anderem");
  kauf.browser.setze((await angemeldeterBesucher("anderes_offenes_konto")).cookie);

  await siehtSeinAbo(meldetAn(await kehrtZurueck(kauf)), "bezahlt_neben_anderem");
});

test("Stripe kennt die Kasse aus dem Kauf-Cookie nicht: Die Rückkehr antwortet 401 ohne Sitzung, statt auf einen Kauf zu vertrösten, den es nicht gibt", async () => {
  const browser = neuerBrowser();
  browser.setze(kaufCookieFuer("cs_gibt_es_nicht"));

  assert.deepEqual(angemeldetWurde(await browser.folge(rueckkehrAdresse("cs_gibt_es_nicht"))), NICHT_ANGEMELDET);
});

test("Das Abo ist schon beendet, wenn der Käufer zum ersten Mal zurückkommt: Er erfährt, dass der Kauf fehlschlug, und es entsteht kein Konto", async () => {
  const kauf = await kauft("gleich_beendet");
  await aboWird(kauf.kasse, { status: "canceled", ended_at: PERIODE.beginn });

  meldetNichtAn(await kehrtZurueck(kauf), ZIEL.FEHLGESCHLAGEN, "ein beendetes Abo öffnet kein Konto");
  assert.deepEqual(await kontenZu(mailadresseVon("gleich_beendet")), []);
});

test("Das Abo endet, nachdem der Käufer zurückgekommen ist: Die Rückkehr-Adresse gibt keine neue Sitzung mehr aus, sondern meldet den Kauf als fehlgeschlagen", async () => {
  const kauf = await kauftUndKehrtZurueck("spaeter_beendet");
  await aboWird(kauf.kasse, { status: "canceled", ended_at: PERIODE.beginn });

  meldetNichtAn(await kehrtZurueck(kauf), ZIEL.FEHLGESCHLAGEN, "das Kauf-Cookie öffnet das Konto nicht mehr");
});
