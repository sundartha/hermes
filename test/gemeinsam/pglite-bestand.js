import { defaultSettings } from "../../src/store.js";
import { BOOTSTRAP_TENANT_ID, makePgStore } from "../pg-helpers.js";
import { markenLesen } from "./ausfall-speicher.js";
import { setzeFrist } from "./frist-setzen.js";

const CENT_JE_EURO = 100;

const ZEILENBEREICHE = Object.freeze({
  tenants: { tabelle: "tenant", konflikt: "id" },
  numbers: { tabelle: "number" },
  calls: { tabelle: "call", spalten: { from: "from_e164", to: "to_e164" } },
  actionItems: { tabelle: "action_item", jeAnruf: true },
  notifications: { tabelle: "notification", jeAnruf: true },
  callCostEvidence: { tabelle: "call_cost_evidence" },
  provisioningJobs: { tabelle: "provisioning_job" },
});

const MANDANTENBEREICHE = Object.freeze({
  settings: { tabelle: "settings", konflikt: "tenant_id", zeile: (werte) => ({ ...defaultSettings(), ...werte }) },
  usage: { tabelle: "usage", konflikt: "tenant_id", spalten: { costCents: "cost_eur" }, zeile: ({ costCents, ...werte }) => ({ ...werte, ...(costCents === undefined ? {} : { costCents: costCents / CENT_JE_EURO }) }) },
  profiles: { tabelle: "profile", zeile: (data) => ({ data }) },
});

const KALENDERTABELLE = { tabelle: "calendar_event", konflikt: "id", spalten: { start: "starts_at", end: "ends_at" } };

const NICHT_AUS_DER_DATENBANK = Object.freeze(["calendar", "usage", "callCostEvidence", "reservations"]);

const spalteVon = (feld) => feld.replace(/[A-Z]/g, (buchstabe) => `_${buchstabe.toLowerCase()}`);

function spaltenWert(typ, wert) {
  if (typ === "jsonb") return JSON.stringify(wert);
  return typ === "text" && typeof wert === "boolean" ? String(wert) : wert;
}

async function spaltenTypen(db, tabelle) {
  const { rows } = await db.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = $1", [tabelle]);
  return new Map(rows.map((zeile) => [zeile.column_name, zeile.data_type]));
}

async function fuegeZeileEin(db, { tabelle, konflikt, spalten = {} }, { werte, pfad }) {
  const typen = await spaltenTypen(db, tabelle);
  const felder = Object.entries(werte).map(([feld, wert]) => {
    const spalte = spalten[feld] ?? spalteVon(feld);
    if (!typen.has(spalte)) throw new Error(`Bestand: ${pfad}.${feld} hat keine Spalte in ${tabelle}`);
    return { spalte, wert };
  });
  const gesetzt = felder.filter(({ wert }) => wert !== null && wert !== undefined);
  const namen = gesetzt.map(({ spalte }) => spalte);
  const platzhalter = namen.map((_name, index) => `$${index + 1}`);
  const ersetzen = konflikt ? ` ON CONFLICT (${konflikt}) DO UPDATE SET ${namen.map((name) => `${name} = EXCLUDED.${name}`).join(", ")}` : "";
  await db.query(
    `INSERT INTO ${tabelle} (${namen.join(", ")}) VALUES (${platzhalter.join(", ")})${ersetzen}`,
    gesetzt.map(({ spalte, wert }) => spaltenWert(typen.get(spalte), wert)),
  );
}

export const fuegeBestandszeileEin = (db, bereich, zeile) => fuegeZeileEin(db, ZEILENBEREICHE[bereich], zeile);

async function fuegeAnrufEin(db, anruf, pfad) {
  const { transcript = [], fristAbfrageAt = null, ...ohneVerlauf } = anruf;
  const zeile = Object.fromEntries(Object.entries(ohneVerlauf).filter(([feld]) => feld !== "actionItemIds"));
  await fuegeZeileEin(db, ZEILENBEREICHE.calls, { werte: { streamToken: "", ...zeile }, pfad });
  if (fristAbfrageAt !== null) await setzeFrist((text, werte) => db.query(text, werte), { callId: anruf.id, art: "abfrage", um: fristAbfrageAt });
  for (const [index, satz] of transcript.entries()) {
    const werte = { callId: anruf.id, tenantId: anruf.tenantId, at: anruf.startedAt, ...satz };
    await fuegeZeileEin(db, { tabelle: "transcript_segment" }, { werte, pfad: `${pfad}.transcript.${index}` });
  }
}

function mitMandant(bestand, eintrag, pfad) {
  const anruf = bestand.calls?.find((kandidat) => kandidat.id === eintrag.callId);
  const tenantId = eintrag.tenantId ?? anruf?.tenantId;
  if (!tenantId) throw new Error(`Bestand: ${pfad}.tenantId fehlt und folgt aus keinem gesäten Anruf`);
  return { ...eintrag, tenantId };
}

async function schreibeZeilen(db, bestand) {
  for (const [bereich, ziel] of Object.entries(ZEILENBEREICHE)) {
    const eintraege = [...(bestand[bereich] ?? []).entries()];
    for (const [index, eintrag] of eintraege.reverse()) {
      const pfad = `${bereich}.${index}`;
      if (bereich === "calls") await fuegeAnrufEin(db, eintrag, pfad);
      else await fuegeZeileEin(db, ziel, { werte: ziel.jeAnruf ? mitMandant(bestand, eintrag, pfad) : eintrag, pfad });
    }
  }
}

async function schreibeKalender(db, bestand) {
  for (const [tenantId, termine] of Object.entries(bestand.calendar ?? {})) {
    for (const [index, termin] of termine.entries()) {
      await fuegeZeileEin(db, KALENDERTABELLE, { werte: { tenantId, ...termin }, pfad: `calendar.${tenantId}.${index}` });
    }
  }
}

async function schreibeMandantenwerte(db, bestand) {
  for (const [bereich, ziel] of Object.entries(MANDANTENBEREICHE)) {
    for (const [tenantId, eintrag] of Object.entries(bestand[bereich] ?? {})) {
      const werte = { tenantId, ...ziel.zeile(eintrag) };
      await fuegeZeileEin(db, ziel, { werte, pfad: `${bereich}.${tenantId}` });
    }
  }
}

const traegtNichts = (wert) => !wert || (typeof wert === "object" && Object.values(wert).every(traegtNichts));

function lehneUngesaetesAb(bestand) {
  for (const [bereich, wert] of Object.entries(bestand)) {
    if (bereich === "calendar") continue;
    if (bereich in ZEILENBEREICHE || bereich in MANDANTENBEREICHE) continue;
    if (!traegtNichts(wert)) throw new Error(`Bestand: ${bereich} wird von der Testhilfe nicht gesät`);
  }
}

function inCent({ costEur, ...werte }) {
  return costEur === undefined ? werte : { ...werte, costCents: Math.round(costEur * CENT_JE_EURO) };
}

function inMandantenForm(bestand) {
  const settings = typeof bestand.settings?.agentName === "string" ? { [BOOTSTRAP_TENANT_ID]: bestand.settings } : bestand.settings;
  const verbrauch = typeof bestand.usage?.costEur === "number" ? { [BOOTSTRAP_TENANT_ID]: bestand.usage } : (bestand.usage ?? {});
  const usage = Object.fromEntries(Object.entries(verbrauch).map(([tenantId, werte]) => [tenantId, inCent(werte)]));
  return { ...bestand, settings, usage };
}

const fehlt = (wert) => wert === null || wert === undefined;

const passtInDerForm = (gesaet, gelesen) =>
  typeof gelesen === "object" && gelesen !== null && (!Array.isArray(gesaet) || gesaet.length === gelesen.length);

const nichtsGesaet = (feld, wert) => feld === "actionItemIds" && wert.length === 0;

function abweichung(gesaet, gelesen, pfad) {
  if (fehlt(gesaet)) return fehlt(gelesen) ? null : pfad;
  if (typeof gesaet !== "object") return Object.is(gesaet, gelesen) ? null : pfad;
  if (!passtInDerForm(gesaet, gelesen)) return pfad;
  for (const [feld, wert] of Object.entries(gesaet)) {
    if (nichtsGesaet(feld, wert)) continue;
    const gefunden = abweichung(wert, gelesen[feld], `${pfad}.${feld}`);
    if (gefunden) return gefunden;
  }
  return null;
}

function pruefeWertgleich(bestand, gelesen) {
  const zeilen = Object.keys(ZEILENBEREICHE).flatMap((bereich) =>
    (bestand[bereich] ?? []).map((eintrag, index) => [eintrag, gelesen[bereich].find((zeile) => zeile.id === eintrag.id), `${bereich}.${index}`]),
  );
  const mandantenwerte = Object.keys(MANDANTENBEREICHE).flatMap((bereich) =>
    Object.entries(bestand[bereich] ?? {}).map(([tenantId, werte]) => [werte, gelesen[bereich][tenantId], `${bereich}.${tenantId}`]),
  );
  for (const [tenantId, liste] of Object.entries(bestand.calendar ?? {})) {
    for (const [index, eintrag] of liste.entries()) {
      mandantenwerte.push([eintrag, gelesen.calendar[tenantId]?.find((termin) => termin.id === eintrag.id), `calendar.${tenantId}.${index}`]);
    }
  }
  for (const [gesaet, wiedergelesen, pfad] of [...zeilen, ...mandantenwerte]) {
    const feld = abweichung(gesaet, wiedergelesen, pfad);
    if (feld) throw new Error(`Bestand: ${feld} ist nicht wertgleich lesbar`);
  }
}

const FRIST_ABFRAGE_SQL = "SELECT call_id, faellig_um FROM anruf_frist WHERE art = 'abfrage'";

async function ergaenzeFristAbfrage(abzug, calls) {
  const { rows } = await abzug.query(FRIST_ABFRAGE_SQL);
  const fristen = new Map(rows.map((zeile) => [zeile.call_id, new Date(zeile.faellig_um).toISOString()]));
  for (const anruf of calls) if (fristen.has(anruf.id)) anruf.fristAbfrageAt = fristen.get(anruf.id);
}

async function leseKalender(speicher, mandanten) {
  const eintraege = await Promise.all(mandanten.map(async ({ id }) => [id, await speicher.getCalendar(id)]));
  return Object.fromEntries(eintraege);
}

const STAMMDATEN_DER_KUNDENZEILE = Object.freeze(["ownerName", "firstName", "country", "timezone", "privateNumber"]);

function stammdatenVon(kunde) {
  return Object.fromEntries(STAMMDATEN_DER_KUNDENZEILE.filter((feld) => !fehlt(kunde[feld])).map((feld) => [feld, kunde[feld]]));
}

async function leseMandant(speicher, mandant) {
  const { felder: aboFelder } = await speicher.aboGelesen(mandant.id);
  return { ...mandant, ...aboFelder, ...stammdatenVon(await speicher.kunde(mandant.id)) };
}

async function leseMandanten(speicher, mandanten) {
  return Promise.all(mandanten.map((mandant) => leseMandant(speicher, mandant)));
}

async function leseEinstellungen(speicher, mandanten) {
  const eintraege = await Promise.all(mandanten.map(async ({ id }) => [id, (await speicher.kunde(id)).settings]));
  return Object.fromEntries(eintraege);
}

async function leseProfile(abzug) {
  const { rows } = await abzug.query(`SELECT tenant_id, data FROM profile`);
  return Object.fromEntries(rows.map((zeile) => [zeile.tenant_id, zeile.data]));
}

async function leseVerbrauch(speicher, mandanten) {
  const eintraege = await Promise.all(mandanten.map(async ({ id }) => [id, await speicher.usageOf(id)]));
  return Object.fromEntries(eintraege);
}

const AUFGABEN_SQL = `SELECT id, call_id AS "callId", text, type, done, created_at AS "createdAt" FROM action_item ORDER BY seq DESC`;

const MELDUNGEN_SQL = `SELECT id, title, body, call_id AS "callId", reason, at FROM notification ORDER BY seq DESC`;

const KOSTENBELEGE_SQL = `SELECT id, tenant_id AS "tenantId", call_id AS "callId", traeger, reife,
  betrag_mikro_cents::int AS "betragMikroCents", waehrung, quelle, beleg_ref AS "belegRef", versuche,
  gemessen_at AS "gemessenAt", abstand_zum_gespraechsende_s AS "abstandZumGespraechsendeS", detail, nachreifbar
  FROM call_cost_evidence ORDER BY call_id, traeger`;

async function leseKostenbelege(abzug) {
  const { rows } = await abzug.query(KOSTENBELEGE_SQL);
  return rows;
}

async function leseAufgaben(abzug) {
  const { rows } = await abzug.query(AUFGABEN_SQL);
  return rows;
}

async function leseMeldungen(abzug) {
  const { rows } = await abzug.query(MELDUNGEN_SQL);
  return rows;
}

const TRANSAKTIONSBEFEHL = /^\s*(BEGIN|COMMIT|ROLLBACK)\b/i;

const ohneEigeneTransaktionen = (abzug) => ({
  query: async (text, werte) => (TRANSAKTIONSBEFEHL.test(text) ? { rows: [] } : abzug.query(text, werte)),
  exec: (sql) => abzug.exec(sql),
});

const KUNDEN_SQL = "SELECT id, status FROM tenant ORDER BY id";

async function bestandAus(abzug) {
  const runner = { withClient: (fn) => fn(ohneEigeneTransaktionen(abzug)) };
  const speicher = makePgStore(runner, { prepareSchema: async () => {} });
  const zustand = await speicher.init();
  const kunden = (await abzug.query(KUNDEN_SQL)).rows;
  const calls = [];
  for (const mandant of kunden) calls.push(...(await speicher.exportTenantDataGelesen(mandant.id)).calls);
  await speicher.drainFlushes();
  const actionItems = await leseAufgaben(abzug);
  const notifications = await leseMeldungen(abzug);
  await ergaenzeFristAbfrage(abzug, calls);
  const outageAlerts = await markenLesen(abzug);
  const settings = await leseEinstellungen(speicher, kunden);
  const profiles = await leseProfile(abzug);
  const tenants = await leseMandanten(speicher, kunden);
  const bilder = await Promise.all(kunden.map(({ id }) => speicher.nummernbildVon(id)));
  const numbers = bilder.flatMap((bild) => bild.numbers);
  const provisioningJobs = bilder.flatMap((bild) => bild.provisioningJobs);
  const gelesen = Object.entries({ ...zustand, tenants, numbers, provisioningJobs, settings, profiles, calls, actionItems, notifications, outageAlerts }).filter(([bereich]) => !NICHT_AUS_DER_DATENBANK.includes(bereich));
  gelesen.push(["calendar", await leseKalender(speicher, kunden)]);
  gelesen.push(["usage", await leseVerbrauch(speicher, kunden)]);
  gelesen.push(["callCostEvidence", await leseKostenbelege(abzug)]);
  return JSON.parse(JSON.stringify(Object.fromEntries(gelesen)));
}

export function leseBestand(db) {
  return db.transaction(async (abzug) => {
    await abzug.exec("RESET ROLE");
    const bestand = await bestandAus(abzug);
    await abzug.rollback();
    return bestand;
  });
}

export async function saeeBestand(db, rohbestand) {
  const bestand = inMandantenForm(rohbestand);
  lehneUngesaetesAb(bestand);
  await schreibeZeilen(db, bestand);
  await schreibeMandantenwerte(db, bestand);
  await schreibeKalender(db, bestand);
  pruefeWertgleich(bestand, await leseBestand(db));
}
