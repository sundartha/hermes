import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";
import { HTTP_STOERUNG, KUNDEN_AENDERN, NUTZER_AENDERN, SUCHE_NACH_EMAIL, workosLehntAb } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { bestehendesKonto, EMAIL, kaufe, KUNDE } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { meldetAn, ZAHLUNGSSTATUS, ZIEL, ZUSTAND } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_VERBOTEN = 403;
const HTTP_ANBIETER_GESTOERT = 502;
const HTTP_NICHT_VERFUEGBAR = 503;
const BERICHTIGEN = "/api/self-service/konto-email";
const BETREIBERWEGE = ["/api/admin/tenants", "/api/billing/platform-costs"];

const NEU = "richtig@kunde.de";
const NOCHMAL_NEU = "ganz.richtig@kunde.de";
const VERGEBEN = "schon.da@kunde.de";

const KONTO_VORHANDEN = { status: 409, koerper: { error: "account_exists" } };
const SCHON_BESTAETIGT = { status: 409, koerper: { error: "email_confirmed" } };
const EMAIL_UNGUELTIG = { status: 400, koerper: { error: "email_invalid" } };
const berichtigtAuf = (email) => ({ status: HTTP_OK, koerper: { email } });

const kaeufer = ({ anbieter }) => anbieter.workos.mitKennung(KUNDE);

function gelesen(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function berichtige(hermes, { sitzung, email }) {
  const { status, body } = await hermes.sende(BERICHTIGEN, sitzung, { email });
  return { status, koerper: gelesen(body) };
}

async function gekauft(hermes, { aboStatus = "active", ziel = ZIEL.FERTIG } = {}) {
  const kauf = kaufe(hermes, { aboStatus });
  return { kauf, sitzung: meldetAn(await hermes.zurueck(kauf), ziel) };
}

async function kundenbereich(hermes, sitzung) {
  const { status, body } = await hermes.hole(ZUSTAND, sitzung);
  assert.equal(status, HTTP_OK, `der Kundenbereich öffnet sich: ${body}`);
  const { accountEmail, emailBerichtigbar } = JSON.parse(body);
  return { accountEmail, emailBerichtigbar };
}

const alles = async (hermes) => ({ ...(await hermes.bestand()), stripeKunden: structuredClone(hermes.anbieter.stripe.kunden) });

async function giltUeberall(hermes, email) {
  const { konten, workosNutzer, stripeKunden } = await alles(hermes);
  assert.deepEqual(
    {
      hermes: konten.map((konto) => konto.email),
      workos: workosNutzer.map((nutzer) => ({ email: nutzer.email, bestaetigt: nutzer.email_verified })),
      stripe: stripeKunden.map((kunde) => kunde.email),
    },
    { hermes: [email], workos: [{ email, bestaetigt: false }], stripe: [email] },
    "unser Konto, WorkOS und Stripe kennen dieselbe E-Mail, und sie gilt noch nicht als bestätigt",
  );
}

test("Hat sich der Käufer bei der E-Mail vertippt, berichtigt er sie mehrfach bei Hermes, WorkOS und Stripe und meldet sich danach mit der richtigen in seinem gekauften Konto an", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kauf, sitzung } = await gekauft(hermes);
    assert.deepEqual(await kundenbereich(hermes, sitzung), { accountEmail: EMAIL, emailBerichtigbar: true });

    assert.deepEqual(await berichtige(hermes, { sitzung, email: " Richtig@Kunde.DE " }), berichtigtAuf(NEU));
    await giltUeberall(hermes, NEU);
    assert.deepEqual(await kundenbereich(hermes, sitzung), { accountEmail: NEU, emailBerichtigbar: true }, "er bleibt angemeldet und kann noch einmal berichtigen");

    assert.deepEqual(await berichtige(hermes, { sitzung, email: NOCHMAL_NEU }), berichtigtAuf(NOCHMAL_NEU));
    await giltUeberall(hermes, NOCHMAL_NEU);
    meldetAn(await hermes.zurueck(kauf));

    const angemeldet = await hermes.anmelden(kaeufer(hermes));
    assert.deepEqual(await kundenbereich(hermes, angemeldet), { accountEmail: NOCHMAL_NEU, emailBerichtigbar: false });
    assert.equal((await hermes.bestand()).mandanten.length, 1, "er landet im gekauften Konto");
  });
});

test("WorkOS erfährt beim Berichtigen, dass die neue E-Mail nicht bestätigt ist", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { sitzung } = await gekauft(hermes);
    const gesendet = [];
    hermes.anbieter.stoere(({ vorgang, json }) => {
      if (vorgang === NUTZER_AENDERN) gesendet.push(json());
      return null;
    });

    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), berichtigtAuf(NEU));

    assert.deepEqual(gesendet, [{ email: NEU, email_verified: false }]);
  });
});

test("Wem die vertippte E-Mail wirklich gehört, der bekommt nach der Berichtigung ein eigenes Konto und nicht das gekaufte", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { sitzung } = await gekauft(hermes);
    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), berichtigtAuf(NEU));

    const sitzungDesAnderen = await hermes.anmelden(hermes.anbieter.workos.anlegen({ email: EMAIL }));

    const { konten } = await hermes.bestand();
    assert.deepEqual(konten.map(({ email }) => email).sort(), [EMAIL, NEU].sort());
    assert.equal(new Set(konten.map((konto) => konto.tenant_id)).size, 2, "jeder hat seinen eigenen Mandanten");
    assert.notEqual(JSON.parse((await hermes.hole(ZAHLUNGSSTATUS, sitzungDesAnderen)).body).planSlug, "starter", "er sieht das fremde Abo nicht");
    assert.equal((await hermes.hole(ZUSTAND, sitzung)).status, HTTP_OK, "der Käufer bleibt angemeldet");
  });
});

test("Auch solange die Zahlung noch offen ist, kann der Käufer seine E-Mail berichtigen", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { sitzung } = await gekauft(hermes, { aboStatus: "past_due", ziel: ZIEL.GLEICH });

    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), berichtigtAuf(NEU));
    await giltUeberall(hermes, NEU);
  });
});

for (const [wem, vorbereiten] of [
  ["einem Nutzer, den es nur bei WorkOS gibt", async ({ anbieter }) => void anbieter.workos.anlegen({ email: VERGEBEN })],
  ["einem Hermes-Konto", (hermes) => bestehendesKonto(hermes, { email: VERGEBEN })],
  [
    "einem Hermes-Konto, dessen Nutzer bei WorkOS fehlt",
    async (hermes) => hermes.anbieter.workos.vergessen((await bestehendesKonto(hermes, { email: VERGEBEN })).nutzer.id),
  ],
  [
    "inzwischen jemandem, den erst WorkOS beim Ändern bemerkt",
    async ({ anbieter }) => anbieter.stoere(({ vorgang }) => (vorgang === NUTZER_AENDERN ? workosLehntAb("email_not_available") : null)),
  ],
]) {
  test(`Gehört die neue E-Mail ${wem}, lehnt Hermes ab und ändert nichts, danach geht eine freie Adresse`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { sitzung } = await gekauft(hermes);
      await vorbereiten(hermes);
      const vorher = await alles(hermes);

      for (const email of [VERGEBEN, ` ${VERGEBEN.toUpperCase()} `]) {
        assert.deepEqual(await berichtige(hermes, { sitzung, email }), KONTO_VORHANDEN, `eingetippt als „${email}“`);
      }
      assert.deepEqual(await alles(hermes), vorher, "Hermes, WorkOS und Stripe bleiben, wie sie waren");

      hermes.anbieter.stoerungBeheben();
      assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), berichtigtAuf(NEU));
    });
  });
}

const KONTEN_FREISCHALTEN = "UPDATE tenant SET status = 'active' WHERE id = $1";

for (const [wer, anmelden] of [
  [
    "Hat der Käufer sein Konto durch die erste Anmeldung bestätigt",
    async (hermes) => {
      await gekauft(hermes);
      return hermes.anmelden(kaeufer(hermes));
    },
  ],
  [
    "Hat ein Kunde sein Konto ohne Kauf registriert",
    async (hermes) => {
      const { nutzer, mandant } = await bestehendesKonto(hermes);
      await hermes.db.query(KONTEN_FREISCHALTEN, [mandant]);
      return hermes.anmelden(nutzer);
    },
  ],
]) {
  test(`${wer}, lässt sich die E-Mail hier nicht mehr ändern, und die Antwort verrät nicht, ob eine Adresse vergeben ist`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const sitzung = await anmelden(hermes);
      hermes.anbieter.workos.anlegen({ email: VERGEBEN });
      const vorher = await alles(hermes);

      assert.deepEqual(await kundenbereich(hermes, sitzung), { accountEmail: EMAIL, emailBerichtigbar: false });
      assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), SCHON_BESTAETIGT);
      assert.deepEqual(await berichtige(hermes, { sitzung, email: VERGEBEN }), SCHON_BESTAETIGT);
      assert.deepEqual(await alles(hermes), vorher, "Hermes, WorkOS und Stripe bleiben, wie sie waren");
    });
  });
}

test("Ist die E-Mail bei WorkOS schon bestätigt, Hermes weiß es aber noch nicht, bleibt sie, wie sie ist", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { sitzung } = await gekauft(hermes);
    kaeufer(hermes).email_verified = true;
    const vorher = await alles(hermes);

    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), SCHON_BESTAETIGT);
    assert.deepEqual(await alles(hermes), vorher, "Hermes, WorkOS und Stripe bleiben, wie sie waren");
  });
});

const keineVerbindung = () => {
  throw new TypeError("fetch failed");
};
const interneStoerung = () => ({ status: HTTP_STOERUNG, koerper: { message: "Internal Server Error" } });

for (const [fall, vorgang, antworten] of [
  ["antwortet auf die Suche nach der neuen E-Mail mit 500", SUCHE_NACH_EMAIL, interneStoerung],
  ["ist bei der Suche nach der neuen E-Mail nicht erreichbar", SUCHE_NACH_EMAIL, keineVerbindung],
  ["antwortet auf das Ändern mit 500", NUTZER_AENDERN, interneStoerung],
  ["ist beim Ändern nicht erreichbar", NUTZER_AENDERN, keineVerbindung],
  ["ändert den Nutzer gerade an anderer Stelle", NUTZER_AENDERN, () => ({ status: HTTP_NICHT_VERFUEGBAR, koerper: { code: "conflict", message: "Retry the request." } })],
  ["erlaubt das Ändern nicht", NUTZER_AENDERN, () => workosLehntAb("email_change_not_allowed")],
]) {
  test(`WorkOS ${fall}: Der Käufer bekommt einen Fehler, seine alte E-Mail bleibt überall, und nach der Störung gelingt es`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { sitzung } = await gekauft(hermes);
      const vorher = await alles(hermes);
      hermes.anbieter.stoere((aufruf) => (aufruf.vorgang === vorgang ? antworten() : null));

      const { status, koerper } = await berichtige(hermes, { sitzung, email: NEU });
      assert.equal(status, HTTP_ANBIETER_GESTOERT, JSON.stringify(koerper));
      assert.deepEqual(await alles(hermes), vorher, "Hermes, WorkOS und Stripe bleiben, wie sie waren");

      hermes.anbieter.stoerungBeheben();
      assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), berichtigtAuf(NEU));
      await giltUeberall(hermes, NEU);
    });
  });
}

const erstAusfuehrenDannAbbrechen = ({ ausfuehren }) => {
  ausfuehren();
  return keineVerbindung();
};

for (const [fall, vorgang, antworten] of [
  ["WorkOS ändert die E-Mail, seine Antwort geht aber verloren", NUTZER_AENDERN, erstAusfuehrenDannAbbrechen],
  ["Stripe antwortet mit 500", KUNDEN_AENDERN, interneStoerung],
  ["Stripe ist nicht erreichbar", KUNDEN_AENDERN, keineVerbindung],
  ["Stripe ändert die E-Mail, seine Antwort geht aber verloren", KUNDEN_AENDERN, erstAusfuehrenDannAbbrechen],
]) {
  test(`${fall}: Der Käufer bekommt einen Fehler, und derselbe Aufruf noch einmal gelingt`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { sitzung } = await gekauft(hermes);
      hermes.anbieter.stoere((aufruf) => (aufruf.vorgang === vorgang ? antworten(aufruf) : null));

      const { status, koerper } = await berichtige(hermes, { sitzung, email: NEU });
      assert.equal(status, HTTP_ANBIETER_GESTOERT, JSON.stringify(koerper));

      hermes.anbieter.stoerungBeheben();
      assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), berichtigtAuf(NEU), "seine eigene, halb geänderte E-Mail gilt nicht als vergeben");
      await giltUeberall(hermes, NEU);
    });
  });
}

test("Eine ungültige E-Mail wird abgelehnt und ändert nichts", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { sitzung } = await gekauft(hermes);
    const vorher = await alles(hermes);

    for (const email of [undefined, null, "", "   ", "richtig.kunde.de", "@kunde.de", 42, [NEU]]) {
      assert.deepEqual(await berichtige(hermes, { sitzung, email }), EMAIL_UNGUELTIG, `eingetippt: ${JSON.stringify(email)}`);
    }
    assert.deepEqual(await alles(hermes), vorher);
  });
});

test("Nur wer im gekauften Konto angemeldet ist, berichtigt die E-Mail: weder das Kauf-Cookie allein noch eine fremde Seite im Browser des Käufers", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kauf, sitzung } = await gekauft(hermes);
    const vorher = await alles(hermes);

    for (const cookie of [undefined, hermes.kaufCookie(kauf)]) {
      assert.equal((await berichtige(hermes, { sitzung: cookie, email: NEU })).status, HTTP_NICHT_ANGEMELDET, `Cookie: ${cookie}`);
    }
    assert.equal((await hermes.sendeVonFremderSeite(BERICHTIGEN, sitzung, { email: NEU })).status, HTTP_VERBOTEN);
    assert.deepEqual(await alles(hermes), vorher);
  });
});

test("Berichtigt der Käufer auf die Adresse eines Betreibers, bekommt er keine Betreiberrechte", ZEITGRENZE, async (t) => {
  await mitHermes(
    t,
    async (hermes) => {
      const { sitzung } = await gekauft(hermes);

      assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), berichtigtAuf(NEU));

      for (const weg of BETREIBERWEGE) assert.equal((await hermes.hole(weg, sitzung)).status, HTTP_VERBOTEN, `${weg} bleibt gesperrt`);
      const betreiber = await hermes.anmelden(kaeufer(hermes));
      for (const weg of BETREIBERWEGE) assert.equal((await hermes.hole(weg, sitzung)).status, HTTP_NICHT_ANGEMELDET, "die Sitzung aus dem Kauf ist beendet");
      assert.equal((await hermes.hole(BETREIBERWEGE[0], betreiber)).status, HTTP_OK, "wer die Adresse bestätigt, ist Betreiber");
    },
    { adminEmails: [NEU] },
  );
});
