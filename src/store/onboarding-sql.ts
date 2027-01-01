import { ownerIdentity } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";

const ONBOARDING_SQL = `UPDATE tenant SET
  owner_name = CASE WHEN COALESCE(owner_name, '') = '' THEN $2 ELSE owner_name END,
  first_name = CASE WHEN COALESCE(owner_name, '') = '' THEN $3 ELSE first_name END`;
const ERSTER_STANDORT = 4;

export async function onboardingSchreiben(
  client: Verbindung,
  {
    standortSpalten,
    tenantId,
    werte,
  }: { standortSpalten: Readonly<Record<string, string>>; tenantId: string; werte: Record<string, unknown> },
): Promise<void> {
  const { firstName, lastName, ...standort } = werte;
  const neu = ownerIdentity(firstName, lastName);
  const gesetzt = Object.entries(standort).flatMap(([feld, wert]) => {
    const spalte = standortSpalten[feld];
    return spalte === undefined ? [] : [{ spalte, wert }];
  });
  const setzen = gesetzt.map(({ spalte }, index) => `, ${spalte} = $${String(index + ERSTER_STANDORT)}`);
  await client.query(`${ONBOARDING_SQL}${setzen.join("")} WHERE id = $1`, [
    tenantId,
    neu.ownerName,
    neu.firstName,
    ...gesetzt.map(({ wert }) => wert),
  ]);
}
