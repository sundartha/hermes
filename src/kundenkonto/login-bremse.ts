import { createHmac, hkdfSync } from "node:crypto";
import { z } from "zod";
import type { Laeufer } from "../kundendaten/eingang.ts";
import { loescheWecker, stelleWecker } from "../utils/eingang.ts";

const HKDF_INFO_LOGIN_BREMSE = Buffer.from("hermes-login-bremse-v1", "utf8");
const HKDF_KEY_LENGTH = 32;

const MAX_GLEICHZEITIG = 4;
const ZAEHLDAUER_ANNAHME_MS = 25;
const ZAEHL_FRIST_MS = 3000;
const MAX_WARTEND = (MAX_GLEICHZEITIG * ZAEHL_FRIST_MS) / ZAEHLDAUER_ANNAHME_MS;

const ZAEHLEN_SQL = `
  INSERT INTO login_bremse AS b (schluessel, anzahl, beginn_ms, fenster_ms)
  VALUES ($1, 1, $2, $3)
  ON CONFLICT (schluessel) DO UPDATE SET
    anzahl = CASE WHEN b.beginn_ms + $3 <= $2 THEN 1 ELSE b.anzahl + 1 END,
    beginn_ms = CASE WHEN b.beginn_ms + $3 <= $2 THEN $2 ELSE b.beginn_ms END,
    fenster_ms = $3
  RETURNING anzahl, beginn_ms`;

const ZAEHLER = z.tuple([z.object({ anzahl: z.coerce.number(), beginn_ms: z.coerce.number() })]);

const ABGELAUFENE_ENTFERNEN_SQL = `DELETE FROM login_bremse WHERE fenster_ms = $1 AND beginn_ms <= $2`;

interface Anfrage {
  schluessel: string;
  nowMs: number;
  windowMs: number;
}

interface Zaehlung {
  anzahl: number;
  beginnMs: number;
}

interface Eintrag {
  anfrage: Anfrage;
  resolve: (zaehlung: Zaehlung) => void;
  reject: (fehler: Error) => void;
}

interface LoginBremse {
  zaehlen: (anfrage: Anfrage) => Promise<Zaehlung>;
}

function deriveLoginBremseKey(sessionSecret: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", sessionSecret, Buffer.alloc(0), HKDF_INFO_LOGIN_BREMSE, HKDF_KEY_LENGTH),
  );
}

export function makeLoginBremse(runner: Laeufer, sessionSecret: string): LoginBremse {
  const key = deriveLoginBremseKey(sessionSecret);
  const verschluesselt = (schluessel: string): string => createHmac("sha256", key).update(schluessel).digest("hex");

  const zaehleInDatenbank = async ({ schluessel, nowMs, windowMs }: Anfrage): Promise<Zaehlung> => {
    const { rows } = await runner.withClient(async (client) => {
      await client.query(ABGELAUFENE_ENTFERNEN_SQL, [windowMs, nowMs - windowMs]);
      return client.query(ZAEHLEN_SQL, [verschluesselt(schluessel), nowMs, windowMs]);
    });
    const [{ anzahl, beginn_ms: beginnMs }] = ZAEHLER.parse(rows);
    return { anzahl, beginnMs };
  };

  const warteschlange = new Set<Eintrag>();
  let laufend = 0;

  const naechste = (): void => {
    const [eintrag] = warteschlange;
    if (!eintrag) return;
    warteschlange.delete(eintrag);
    starte(eintrag);
  };

  const starte = ({ anfrage, resolve, reject }: Eintrag): void => {
    laufend += 1;
    void zaehleInDatenbank(anfrage)
      .then(resolve, reject)
      .finally(() => {
        laufend -= 1;
        naechste();
      });
  };

  return {
    zaehlen(anfrage) {
      return new Promise((resolve, reject) => {
        if (warteschlange.size >= MAX_WARTEND) {
          reject(new Error("login-bremse: Warteschlange voll"));
          return;
        }
        const eintrag: Eintrag = {
          anfrage,
          resolve: (zaehlung) => {
            loescheWecker(frist);
            resolve(zaehlung);
          },
          reject: (fehler) => {
            loescheWecker(frist);
            reject(fehler);
          },
        };
        const frist = stelleWecker(() => {
          warteschlange.delete(eintrag);
          reject(new Error("login-bremse: Zaehlen ueberschreitet die Frist"));
        }, ZAEHL_FRIST_MS);
        if (laufend < MAX_GLEICHZEITIG) starte(eintrag);
        else warteschlange.add(eintrag);
      });
    },
  };
}
