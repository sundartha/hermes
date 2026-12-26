import assert from "node:assert/strict";

import { PREIS } from "./kauf-ohne-anmeldung.js";
import { aboBeiStripe, HTTP_STOERUNG, ZUSTIMMUNG } from "./kauf-ohne-anmeldung-anbieter.js";

export const KUNDE = "cus_kauf_ohne_konto";
const EMAIL_WIE_EINGETIPPT = "Max.Muster@Kunde.DE";
export const EMAIL = "max.muster@kunde.de";

export const kaufe = ({ anbieter }, angaben = {}) =>
  anbieter.stripe.kaufAnlegen({ kunde: KUNDE, preis: PREIS.starter, email: EMAIL_WIE_EINGETIPPT, ...angaben });

export const mandantZu = ({ mandanten }, kunde = KUNDE) => mandanten.filter((mandant) => mandant.stripe_customer_id === kunde);

export const abostand = ({ status, abo_zustand: zustand, stripe_plan_slug: tarif, stripe_subscription_id: abo }) => ({ status, zustand, tarif, abo });

export async function genauEinKonto(hermes, { abo }) {
  const bestand = await hermes.bestand();
  const gekauft = mandantZu(bestand);
  assert.equal(gekauft.length, 1, "zum bezahlten Kauf gehört genau ein Mandant");
  const [mandant] = gekauft;
  assert.deepEqual(abostand(mandant), { status: "active", zustand: "aktiv", tarif: "starter", abo: abo.id });
  const nutzer = bestand.workosNutzer.filter(({ external_id: kennung }) => kennung === KUNDE);
  assert.equal(nutzer.length, 1, "bei WorkOS gibt es zu diesem Kauf genau einen Nutzer");
  assert.deepEqual(
    bestand.konten.map(({ sub, tenant_id: tenant, email }) => ({ sub, tenant, email })),
    [{ sub: nutzer[0].id, tenant: mandant.id, email: EMAIL }],
    "das Konto gehört dem WorkOS-Nutzer des Käufers",
  );
  assert.equal(bestand.mandanten.length, 1, "kein weiterer Mandant");
  assert.deepEqual([...new Set(hermes.bestellt)], [mandant.id], "die Nummer ist für diesen Mandanten bestellt");
  return mandant;
}

export const verlorenGegangen = ({ anbieter }, meldung) => anbieter.stripe.ereignisse.push(meldung);

export const WORKOS_AUSFAELLE = [
  ["antwortet mit 500", () => ({ status: HTTP_STOERUNG, koerper: { message: "Internal Server Error" } })],
  [
    "antwortet gar nicht",
    () => {
      throw new TypeError("fetch failed");
    },
  ],
];

export const KONTEN_SPERREN = `
  CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_sperre BEFORE INSERT ON account FOR EACH ROW EXECUTE FUNCTION test_sperre();`;
export const KONTEN_FREIGEBEN = "DROP TRIGGER test_sperre ON account";

const EIGENER_MANDANT = "SELECT tenant_id FROM account WHERE sub = $1";

export async function bestehendesKonto(hermes, { stripeKunde = null, kennung = null, email = EMAIL } = {}) {
  const nutzer = hermes.anbieter.workos.anlegen({ email, vorname: "Maxi", nachname: "Bestand", kennung });
  await hermes.anmelden(nutzer);
  const { rows } = await hermes.db.query(EIGENER_MANDANT, [nutzer.id]);
  if (stripeKunde) await hermes.store.setTenantStripe(rows[0].tenant_id, { customerId: stripeKunde });
  return { nutzer, mandant: rows[0].tenant_id };
}

export const MANDANT_SPERREN = `
  CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_sperre BEFORE UPDATE ON tenant FOR EACH ROW EXECUTE FUNCTION test_sperre();`;

export const ersetze = (liste, inhalt) => liste.splice(0, liste.length, ...inhalt);

export async function angemeldetGekauft(hermes, { kauf: angaben = {}, stripeKunde = KUNDE, gespeichert = null, abos = null } = {}) {
  const { stripe } = hermes.anbieter;
  const { nutzer, mandant } = await bestehendesKonto(hermes, { stripeKunde });
  const angemeldet = await hermes.anmelden(nutzer);
  const kauf = kaufe(hermes, { metadata: ZUSTIMMUNG, ...angaben });
  if (gespeichert) await hermes.store.setTenantSubscription(mandant, { planSlug: "starter", ...gespeichert });
  if (abos) ersetze(stripe.abos, abos(kauf.abo));
  return { kauf, kommtZurueck: (angaben = {}) => hermes.zurueck({ ...kauf, ...angaben }, [angemeldet]) };
}

export const mandantOhneKonto = ({ db }, { nutzer }) => db.query("DELETE FROM account WHERE sub = $1", [nutzer.id]);

export const FREMDE_KONTEN = [
  ["einem Nutzer, den es nur bei WorkOS gibt", async ({ anbieter }) => void anbieter.workos.anlegen({ email: EMAIL })],
  ["einem Konto ohne Abo", (hermes) => bestehendesKonto(hermes)],
  ["einem Konto mit eigenem Stripe-Kunden", (hermes) => bestehendesKonto(hermes, { stripeKunde: "cus_schon_da" })],
  [
    "einem Konto, dessen Nutzer bei WorkOS fehlt",
    async (hermes) => {
      const { nutzer } = await bestehendesKonto(hermes);
      hermes.anbieter.workos.vergessen(nutzer.id);
    },
  ],
  [
    "einem Konto, dessen Nutzer bei WorkOS fehlt, während der Käufer dort schon einen Nutzer hat",
    async (hermes) => {
      const { nutzer } = await bestehendesKonto(hermes);
      hermes.anbieter.workos.vergessen(nutzer.id);
      hermes.anbieter.workos.anlegen({ email: EMAIL, kennung: KUNDE });
    },
  ],
  ["dem Käufer selbst, dessen Mandant aber schon einen anderen Stripe-Kunden hat", (hermes) => bestehendesKonto(hermes, { stripeKunde: "cus_schon_da", kennung: KUNDE })],
];

export const KEIN_KAUF_OHNE_ANMELDUNG = [
  ["die Sitzung stammt von einem angemeldeten Käufer", { metadata: ZUSTIMMUNG }],
  ["die Bezahlung ist noch offen", { sitzung: "open" }],
  ["die Sitzung ist abgelaufen", { sitzung: "expired" }],
  ["das Abo ist schon beendet", { aboStatus: "canceled" }],
];

export const UNKLARE_ABOS = [
  ["der Preis gehört zu keinem Tarif", (abo) => [{ ...abo, items: aboBeiStripe({ id: abo.id, kunde: KUNDE, preis: "price_unbekannt" }).items }]],
  ["zwei Abos laufen", (abo) => [abo, aboBeiStripe({ id: "sub_zweites", kunde: KUNDE, preis: PREIS.business })]],
  ["Stripe zeigt noch kein Abo", () => []],
];
