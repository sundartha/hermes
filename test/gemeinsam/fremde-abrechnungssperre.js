import { halteDatenbankAn, hermesImSelbenProzess } from "./datenbank-stoerung.js";

const SPERRE_GILT_S = 3600;
const ABGEWIESEN_UND_WIEDER_VERSUCHT = 2;

export async function sperreFuerAndereInstanzen(db, schluessel) {
  const { rows } = await db.query("SELECT FROM stripe_ereignis_register WHERE schluessel = $1 AND sperre_inhaber IS NOT NULL AND sperre_bis > now()", [schluessel]);
  return rows.length > 0 ? "belegt" : "frei";
}

export async function andereInstanzHaeltSperre(t, db, schluessel) {
  const hermes = hermesImSelbenProzess((text, werte) => db.query(text, werte));
  await db.query(
    `INSERT INTO stripe_ereignis_register (schluessel, sperre_inhaber, sperre_bis)
     VALUES ($1, 'andere-instanz', now() + ($2::int * interval '1 second'))
     ON CONFLICT (schluessel) DO UPDATE SET sperre_inhaber = EXCLUDED.sperre_inhaber, sperre_bis = EXCLUDED.sperre_bis`,
    [schluessel, SPERRE_GILT_S],
  );
  const versuche = await halteDatenbankAn(t, hermes, { tabelle: "stripe_ereignis_register", bei: "INSERT", wenn: `NEW.schluessel = '${schluessel}'` });
  await versuche.freigeben();
  return {
    bisHermesDaranWartet: (arbeit) =>
      Promise.race([hermes.warteBis(t, async () => (await versuche.halte()) >= ABGEWIESEN_UND_WIEDER_VERSUCHT), arbeit]),
    freigeben: () => db.query("UPDATE stripe_ereignis_register SET sperre_inhaber = NULL, sperre_bis = NULL WHERE schluessel = $1", [schluessel]),
    beheben: versuche.beheben,
  };
}
