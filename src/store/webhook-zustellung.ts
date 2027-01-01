import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { z } from "zod";

import { ohneZeitpunkt } from "../db/antwortfrist.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { MS_PER_SECOND, imHintergrund, istFristfehler, type Zeitplaner } from "../utils/eingang.ts";
import type { macheLaufendeVerbindung } from "./verbindung.ts";
import { mitZeitgrenze } from "./zeitgrenze.ts";

export const WEBHOOK_ZUSTELLUNG_SECRET_MIN_LENGTH = 32;
const GUELTIGKEIT_S = 300;
const HKDF_KEY_LENGTH = 32;
const HKDF_INFO_ANKER = Buffer.from("hermes-webhook-zustellung-anker-v1", "utf8");
const HKDF_INFO_KOERPER = Buffer.from("hermes-webhook-zustellung-koerper-v1", "utf8");
const CIPHER = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KENNUNG_BYTES = 16;

const BYTES = z.instanceof(Buffer).nullable();
const ZEILE = z.object({
  anker: z.string(),
  kennung: z.string(),
  status: z.number().nullable(),
  content_type: z.string().nullable(),
  iv: BYTES,
  koerper: BYTES,
  tag: BYTES,
});
const ZEILEN = z.array(ZEILE);
const ANNAHMEN = z.array(ZEILE.extend({ alter_ms: z.number() }));

type Laeufer = ReturnType<typeof macheLaufendeVerbindung>;
type Zeile = z.infer<typeof ZEILE>;

interface Schluessel {
  anker: Buffer;
  koerper: Buffer;
}

interface Bindung {
  anker: string[];
  callSid: string;
}

interface Hashbindung {
  hashes: string[];
  callSid: string;
}

interface Zusatz {
  ankerHash: string;
  kennung: string;
  status: number | null;
  contentType: string | null | undefined;
  callSid: string;
}

interface Verschluesselt {
  iv: Buffer;
  koerper: Buffer;
  tag: Buffer;
}

interface Antwort {
  status: number;
  contentType?: string | null | undefined;
  body: string | Buffer;
}

interface GespeicherteAntwort {
  status: number;
  contentType: string | null;
  body: Buffer;
}

type Annahme =
  | { eigen: true; kennung: string }
  | { eigen: false; kennung: null; antwort: null }
  | { eigen: false; kennung: string; alterMs: number; antwort: GespeicherteAntwort | null };

interface Gelesen {
  antwort: GespeicherteAntwort | null;
  offen: boolean;
}

interface Rueckrufe {
  beiSpaeterFreigabe?: () => void;
  beiSpaeterFehler?: (err: unknown) => void;
}

interface Loeschtakt {
  runner: Laeufer;
  taktMs: number;
  mitAblage: boolean;
  zeitplan: Zeitplaner;
}

interface WebhookZustellung {
  freigeben: (kennung: string, bindung: Bindung) => Promise<unknown>;
  lies: (kennung: string, bindung: Bindung) => Promise<Gelesen>;
  annehmen: (bindung: Bindung, rueckrufe?: Rueckrufe) => Promise<Annahme>;
  uebernehmen: (kennung: string, bindung: Bindung, rueckrufe?: Rueckrufe) => Promise<Annahme>;
  beantworten: (kennung: string, bindung: Bindung, antwort: Antwort) => Promise<void>;
}

export function leiteSchluesselAb(secret: unknown): Schluessel | null {
  if (typeof secret !== "string" || secret.length < WEBHOOK_ZUSTELLUNG_SECRET_MIN_LENGTH) return null;
  const ableiten = (info: Buffer): Buffer => Buffer.from(hkdfSync("sha256", secret, "", info, HKDF_KEY_LENGTH));
  return { anker: ableiten(HKDF_INFO_ANKER), koerper: ableiten(HKDF_INFO_KOERPER) };
}

const zusatzdaten = ({ ankerHash, kennung, status, contentType, callSid }: Zusatz): Buffer =>
  Buffer.from(JSON.stringify([ankerHash, kennung, status, contentType ?? "", callSid]), "utf8");

function verschluesseln(schluessel: Buffer, { bindung, inhalt }: { bindung: Zusatz; inhalt: Buffer }): Verschluesselt {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, schluessel, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(zusatzdaten(bindung));
  const koerper = Buffer.concat([cipher.update(inhalt), cipher.final()]);
  return { iv, koerper, tag: cipher.getAuthTag() };
}

function entschluesseln(
  schluessel: Buffer,
  { ankerHash, zeile, callSid }: { ankerHash: string; zeile: Zeile; callSid: string },
): Buffer | null {
  if (!zeile.koerper || !zeile.iv || !zeile.tag) return null;
  try {
    const decipher = createDecipheriv(CIPHER, schluessel, zeile.iv, { authTagLength: TAG_BYTES });
    const { kennung, status, content_type: contentType } = zeile;
    decipher.setAAD(zusatzdaten({ ankerHash, kennung, status, contentType, callSid }));
    decipher.setAuthTag(zeile.tag);
    return Buffer.concat([decipher.update(zeile.koerper), decipher.final()]);
  } catch {
    return null;
  }
}

const wirfWeiter = (err: unknown): never => {
  throw err;
};

const nurEigeneAnnahme = (ergebnis: Annahme): boolean => ergebnis.eigen;

const ABGELAUFENE_LOESCHEN_SQL = `DELETE FROM webhook_zustellung
  WHERE anker = ANY($1::text[]) AND angenommen_um <= now() - make_interval(secs => $2)`;
const ANNEHMEN_SQL = `INSERT INTO webhook_zustellung (anker, kennung)
  SELECT anker, $2 FROM unnest($1::text[]) AS anker ON CONFLICT (anker) DO NOTHING RETURNING anker`;
const AELTESTE_ANNAHME_SQL = `SELECT anker, kennung, status, content_type, iv, koerper, tag,
  (extract(epoch FROM now() - angenommen_um) * $2::int)::int AS alter_ms
  FROM webhook_zustellung WHERE anker = ANY($1::text[]) ORDER BY angenommen_um, anker LIMIT 1`;
const LIES_SQL = `SELECT anker, kennung, status, content_type, iv, koerper, tag
  FROM webhook_zustellung WHERE kennung = $1 AND anker = ANY($2::text[]) ORDER BY anker`;
const BEANTWORTEN_SQL = `UPDATE webhook_zustellung
  SET status = $3, content_type = $4, iv = $5, koerper = $6, tag = $7
  WHERE anker = $1 AND kennung = $2`;
const FREIGEBEN_SQL = `DELETE FROM webhook_zustellung
  WHERE kennung = $1 AND anker = ANY($2::text[]) AND koerper IS NULL`;
const ALLE_ABGELAUFENEN_LOESCHEN_SQL = `DELETE FROM webhook_zustellung
  WHERE angenommen_um <= now() - make_interval(secs => $1)`;
const FEHLERCODE_UNBEKANNT = "unbekannt";
const FEHLERCODE_FRIST = "frist";

const loeschFehlercode = (err: unknown): string =>
  String(Reflect.get(Object(err), "code") ?? (istFristfehler(err) ? FEHLERCODE_FRIST : FEHLERCODE_UNBEKANNT));

export function loescheAbgelaufene(runner: Laeufer): Promise<unknown> {
  return mitZeitgrenze(runner, { arbeit: (client) => client.query(ALLE_ABGELAUFENEN_LOESCHEN_SQL, [GUELTIGKEIT_S]) });
}

export async function planeLoeschtakt({ runner, taktMs, mitAblage, zeitplan }: Loeschtakt): Promise<void> {
  const meldeFehler = (err: unknown): void => {
    console.error(`[webhook-zustellung] loeschen_fehlgeschlagen code=${loeschFehlercode(err)}`);
  };
  console.log(
    `[webhook-zustellung] loeschtakt_ms=${String(taktMs)} ablage=${mitAblage ? "datenbank" : "speicher"}`,
  );
  await zeitplan.plane("webhook-zustellung", taktMs, { lauf: () => loescheAbgelaufene(runner), beiFehler: meldeFehler });
}

export function makeWebhookZustellung({ runner, schluessel }: { runner: Laeufer; schluessel: Schluessel }): WebhookZustellung {
  const ankerHash = (anker: string): string => createHmac("sha256", schluessel.anker).update(anker).digest("hex");
  const hashesVon = (anker: string[]): string[] => [...new Set(anker.map(ankerHash))].sort();

  function antwortAus(zeile: Zeile, { hashes, callSid }: Hashbindung): GespeicherteAntwort | null {
    if (!hashes.includes(zeile.anker)) return null;
    const inhalt = entschluesseln(schluessel.koerper, { ankerHash: zeile.anker, zeile, callSid });
    if (!inhalt || zeile.status === null) return null;
    return { status: zeile.status, contentType: zeile.content_type, body: inhalt };
  }

  async function annehmenIn(client: Verbindung, { hashes, callSid }: Hashbindung): Promise<Annahme> {
    const kennung = randomBytes(KENNUNG_BYTES).toString("hex");
    await client.query(ABGELAUFENE_LOESCHEN_SQL, [hashes, GUELTIGKEIT_S]);
    const { rowCount } = await client.query(ANNEHMEN_SQL, [hashes, kennung]);
    if (rowCount === hashes.length) return { eigen: true, kennung };
    const { rows } = await client.query(AELTESTE_ANNAHME_SQL, [hashes, MS_PER_SECOND]);
    const [aelteste] = ANNAHMEN.parse(rows);
    if (!aelteste) return { eigen: false, kennung: null, antwort: null };
    return {
      eigen: false,
      kennung: aelteste.kennung,
      alterMs: aelteste.alter_ms,
      antwort: antwortAus(aelteste, { hashes, callSid }),
    };
  }

  async function uebernehmenIn(
    client: Verbindung,
    { kennung, hashes, callSid }: Hashbindung & { kennung: string },
  ): Promise<Annahme> {
    await client.query(FREIGEBEN_SQL, [kennung, hashes]);
    return annehmenIn(client, { hashes, callSid });
  }

  async function liesIn(client: Verbindung, { kennung, bindung }: { kennung: string; bindung: Bindung }): Promise<Gelesen> {
    const hashes = hashesVon(bindung.anker);
    const { rows } = await client.query(LIES_SQL, [kennung, hashes]);
    const zeilen = ZEILEN.parse(rows);
    const antworten = zeilen.map((zeile) => antwortAus(zeile, { hashes, callSid: bindung.callSid }));
    const antwort = antworten.find(Boolean) ?? null;
    return { antwort, offen: !antwort && zeilen.length > 0 && zeilen.every((zeile) => !zeile.koerper) };
  }

  async function beantwortenIn(
    client: Verbindung,
    { kennung, bindung: { anker, callSid }, antwort }: { kennung: string; bindung: Bindung; antwort: Antwort },
  ): Promise<void> {
    const inhalt = Buffer.from(antwort.body);
    for (const hash of hashesVon(anker)) {
      const zusatz = { ankerHash: hash, kennung, status: antwort.status, contentType: antwort.contentType, callSid };
      const { iv, koerper, tag } = verschluesseln(schluessel.koerper, { bindung: zusatz, inhalt });
      await client.query(BEANTWORTEN_SQL, [
        hash,
        kennung,
        antwort.status,
        antwort.contentType ?? null,
        iv,
        koerper,
        tag,
      ]);
    }
  }

  const freigebenHashes = (kennung: string, hashes: string[]): Promise<unknown> =>
    ohneZeitpunkt(() => mitZeitgrenze(runner, { arbeit: (client) => client.query(FREIGEBEN_SQL, [kennung, hashes]) }));

  const spaetFreigeben = (hashes: string[], { beiSpaeterFreigabe, beiSpaeterFehler = wirfWeiter }: Rueckrufe) => (ergebnis: Annahme): void => {
    if (ergebnis.eigen) imHintergrund(() => freigebenHashes(ergebnis.kennung, hashes).then(beiSpaeterFreigabe), beiSpaeterFehler);
  };

  return {
    freigeben(kennung, bindung) {
      return freigebenHashes(kennung, hashesVon(bindung.anker));
    },

    lies(kennung, bindung) {
      return mitZeitgrenze(runner, { arbeit: (client) => liesIn(client, { kennung, bindung }) });
    },

    annehmen({ anker, callSid }, rueckrufe = {}) {
      const hashes = hashesVon(anker);
      const arbeit = (client: Verbindung): Promise<Annahme> => annehmenIn(client, { hashes, callSid });
      const spaet = spaetFreigeben(hashes, rueckrufe);
      return mitZeitgrenze(runner, { arbeit, speichern: nurEigeneAnnahme }, spaet);
    },

    uebernehmen(kennung, { anker, callSid }, rueckrufe = {}) {
      const hashes = hashesVon(anker);
      const arbeit = (client: Verbindung): Promise<Annahme> => uebernehmenIn(client, { kennung, hashes, callSid });
      const spaet = spaetFreigeben(hashes, rueckrufe);
      return mitZeitgrenze(runner, { arbeit, speichern: nurEigeneAnnahme }, spaet);
    },

    beantworten(kennung, bindung, antwort) {
      return mitZeitgrenze(runner, { arbeit: (client) => beantwortenIn(client, { kennung, bindung, antwort }) });
    },
  };
}
