import { z } from "zod";

import { type GespeicherterAnruf, BESTAETIGTE_ZEITZONE_PAARE } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import * as regeln from "./anruf-felder.ts";
import type { Bindung, Feldaenderung, Feldregel, GehalteneBindung } from "./anruf-felder.ts";
import type { AnrufZeileAendern, Feld, Spaltenpaar } from "./anruf-zeile-aendern-sql.ts";
import type { Schreibreihe } from "./schreibreihe.ts";
import type { WacheRegister } from "./wache-register.ts";

const KONVERSATION_SPEICHERN_SQL = `WITH vorher AS (SELECT elevenlabs_conversation_id AS id, el_bound_at AS bound_at FROM call WHERE tenant_id = $1 AND id = $2),
  neu AS (UPDATE call SET elevenlabs_conversation_id = $3, el_bound_at = COALESCE(el_bound_at, $4) WHERE tenant_id = $1 AND id = $2 AND status = 'active' AND (elevenlabs_conversation_id IS NULL OR elevenlabs_conversation_id = $3) RETURNING 1)
  SELECT (SELECT count(*) FROM neu)::int AS geschrieben, vorher.id, vorher.bound_at FROM vorher`;
const KONVERSATION_ZEILEN = z.array(z.object({ geschrieben: z.number(), id: z.string().nullable(), bound_at: z.date().nullable() }));

const ERFASSTE_FELDER: readonly Spaltenpaar[] = [
  ["appointment_date", "appointmentDate"],
  ["appointment_time", "appointmentTime"],
  ["amount", "amount"],
  ["currency", "currency"],
];
const UEBERGABE_RUECKFALL: readonly Spaltenpaar[] = [["el_fallback_at", "elFallbackAt"]];

type Gebunden = Pick<GespeicherterAnruf, "id" | "tenantId" | "elevenlabsConversationId" | "elBoundAt">;
type Speicherstand = "gespeichert" | "anruf-fehlt" | "nicht-geschrieben" | GehalteneBindung;

interface Abhaengigkeiten {
  wache: WacheRegister;
  schreibreihe: Pick<Schreibreihe, "anlegenGescheitert">;
  anrufZeileAendern: AnrufZeileAendern;
  schreibeMitVerbindung: <T>(callId: string, arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
}

type Schreiber<Wert> = (callId: string, wert: Wert) => Promise<GespeicherterAnruf | null>;
type Wertvon<Regel> = Regel extends Feldregel<infer Wert> ? Wert : never;

interface Bindungswunsch {
  conversationId: unknown;
  nowIso: unknown;
  stand?: GespeicherterAnruf | null;
}

interface AnrufFelder {
  recordFailureReason: Schreiber<Wertvon<typeof regeln.recordFailureReason>>;
  recordElevenlabsConversationId: Schreiber<Wertvon<typeof regeln.recordElevenlabsConversationId>>;
  recordSipCallId: Schreiber<Wertvon<typeof regeln.recordSipCallId>>;
  recordCostProfile: Schreiber<Wertvon<typeof regeln.recordCostProfile>>;
  recordCallControlId: Schreiber<Wertvon<typeof regeln.recordCallControlId>>;
  recordElCallControlId: Schreiber<Wertvon<typeof regeln.recordElCallControlId>>;
  recordActualSender: Schreiber<Wertvon<typeof regeln.recordActualSender>>;
  recordProviderCollectedFields: Schreiber<Wertvon<typeof regeln.recordProviderCollectedFields>>;
  merkeBestaetigteZeitzone: Schreiber<Wertvon<typeof regeln.merkeBestaetigteZeitzone>>;
  markInboundElFallback: (callId: string, atIso: unknown) => Promise<Feldaenderung>;
  bindInboundElConversation: (callId: string, wunsch: Bindungswunsch) => Bindung & { dauerhaft?: Promise<boolean> };
}

export function zeileFehlt({ wache, schreibreihe }: Pick<Abhaengigkeiten, "wache" | "schreibreihe">, callId: string): void {
  if (schreibreihe.anlegenGescheitert(callId)) return;
  wache.austragenWennBestaetigt(callId);
}

function macheFeldschreiber({ wache, schreibreihe, anrufZeileAendern }: Abhaengigkeiten) {
  return {
    einmal:
      <Wert>(feld: Feld, regel: Feldregel<Wert>): Schreiber<Wert> =>
      async (callId, wert) => {
        const { verworfen } = regel({ calls: [] }, callId, wert);
        if (!wert || verworfen) return null;
        const anruf = await anrufZeileAendern({ callId, feld, anwenden: (bestand, id) => regel(bestand, id, wert) });
        if (anruf) wache.nachfuehren(anruf);
        else zeileFehlt({ wache, schreibreihe }, callId);
        return anruf;
      },
    ueberschreibend:
      <Wert>(spalten: readonly Spaltenpaar[], regel: Feldregel<Wert>): Schreiber<Wert> =>
      async (callId, wert) => {
        const anruf = await anrufZeileAendern({ callId, spalten, anwenden: (bestand, id) => regel(bestand, id, wert) });
        if (!anruf) zeileFehlt({ wache, schreibreihe }, callId);
        return anruf;
      },
  };
}

function macheRueckfall({ wache, anrufZeileAendern }: Abhaengigkeiten): AnrufFelder["markInboundElFallback"] {
  return async (callId, atIso) => {
    let ergebnis = regeln.markInboundElFallback({ calls: [] }, callId, atIso);
    await anrufZeileAendern({
      callId,
      spalten: UEBERGABE_RUECKFALL,
      anwenden: (bestand, id) => {
        ergebnis = regeln.markInboundElFallback(bestand, id, atIso);
      },
    });
    wache.nachfuehren(ergebnis.call);
    return ergebnis;
  };
}

function konversationSpeichern(client: Verbindung, call: Gebunden): Promise<Speicherstand> {
  return imMandantenArbeit(client, { tenantId: call.tenantId }, async () => {
    const { rows } = await client.query(KONVERSATION_SPEICHERN_SQL, [call.tenantId, call.id, call.elevenlabsConversationId, call.elBoundAt]);
    const gehalten = KONVERSATION_ZEILEN.parse(rows)[0];
    if (!gehalten) return "anruf-fehlt";
    if (gehalten.geschrieben === 1) return "gespeichert";
    if (!gehalten.id || gehalten.id === call.elevenlabsConversationId) return "nicht-geschrieben";
    return { conversationId: gehalten.id, boundAt: gehalten.bound_at };
  });
}

function macheBindung({ wache, schreibreihe, schreibeMitVerbindung }: Abhaengigkeiten): AnrufFelder["bindInboundElConversation"] {
  async function speichern(call: GespeicherterAnruf, neu: Gebunden): Promise<boolean> {
    const stand = await schreibeMitVerbindung(neu.id, (client) => konversationSpeichern(client, neu));
    if (typeof stand === "object") regeln.uebernehmeGehalteneBindung(call, stand);
    else if (stand === "gespeichert" || (stand === "anruf-fehlt" && !schreibreihe.anlegenGescheitert(neu.id))) Object.assign(call, neu);
    wache.nachfuehren(call);
    return typeof stand !== "object";
  }

  return (callId, { conversationId, nowIso, stand }) => {
    if (stand?.id !== callId) return { call: null, changed: false, bound: false };
    const call = structuredClone(stand);
    const { elevenlabsConversationId, elBoundAt } = call;
    const ergebnis = regeln.bindInboundElConversation({ calls: [call] }, callId, { conversationId, nowIso });
    if (!ergebnis.changed) return ergebnis;
    const neu = { id: call.id, tenantId: call.tenantId, elevenlabsConversationId: call.elevenlabsConversationId, elBoundAt: call.elBoundAt };
    Object.assign(call, { elevenlabsConversationId, elBoundAt });
    return { ...ergebnis, dauerhaft: speichern(call, neu) };
  };
}

export function macheAnrufFelder(abhaengigkeiten: Abhaengigkeiten): AnrufFelder {
  const { einmal, ueberschreibend } = macheFeldschreiber(abhaengigkeiten);
  return {
    recordFailureReason: einmal("failureReason", regeln.recordFailureReason),
    recordElevenlabsConversationId: einmal("elevenlabsConversationId", regeln.recordElevenlabsConversationId),
    recordSipCallId: einmal("sipCallId", regeln.recordSipCallId),
    recordCostProfile: einmal("costProfile", regeln.recordCostProfile),
    recordCallControlId: einmal("callControlId", regeln.recordCallControlId),
    recordElCallControlId: einmal("elCallControlId", regeln.recordElCallControlId),
    recordActualSender: einmal("actualSender", regeln.recordActualSender),
    recordProviderCollectedFields: ueberschreibend(ERFASSTE_FELDER, regeln.recordProviderCollectedFields),
    merkeBestaetigteZeitzone: ueberschreibend(BESTAETIGTE_ZEITZONE_PAARE, regeln.merkeBestaetigteZeitzone),
    markInboundElFallback: macheRueckfall(abhaengigkeiten),
    bindInboundElConversation: macheBindung(abhaengigkeiten),
  };
}
