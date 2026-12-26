export { eingabefehlerKoerper, invalidText, validateAssistantContext, validateMandate } from "./anruf-eingabe-texte.ts";
export type { Eingabefehler } from "./anruf-eingabe-texte.ts";
export { entferneKlammern } from "./audio-tags.ts";
export { ergebnisVorbefuellung } from "./ergebnis-zustand-texte.ts";
export {
  BEGRUESSUNG_BESTAND,
  PLACEHOLDER_OPENER,
  begruessungAus,
  besitzerEroeffnung,
  drittEroeffnung,
  kiSatzVorErsterFrage,
  sprachwahlAus,
} from "./eroeffnung.ts";
export { ALL_GREETING_TEMPLATES, greetingTemplatesFor } from "./greeting-catalog.ts";
export { hasInboundNotice, mitRueckfallHinweis } from "./inbound-notice.ts";
export { EROEFFNUNG_VARIANTE, inboundEroeffnungDefekte } from "./inbound-opening.ts";
export { kundentext } from "./kundentext.ts";
export type { Textpaket } from "./kundentext.ts";
export { DEFAULT_GREETING, LOCALES, PERSONA_STYLE_IDS, afterGreeting, localeFor } from "./locales.ts";
export { MCP_EINGABE_TEXTE } from "./mcp-eingabe-texte.ts";
export { MCP_ERROR_CODE, MCP_TEXTS } from "./mcp-texts.ts";
export { nummerStatusText } from "./nummer-status-text.ts";
export { RUECKFALL_SPRACHE, sprachangabeOf, spracheVon } from "./sprache.ts";
export { STATUSZEILE_TEXTE } from "./statuszeile-texte.ts";
export type { StatuszeilenTexte } from "./statuszeile-texte.ts";
export { bezahlseiteZustimmungText } from "./bezahlseite-zustimmung-text.ts";
export { widerrufZustimmung, widerrufZustimmungText } from "./widerruf-zustimmung-text.ts";
