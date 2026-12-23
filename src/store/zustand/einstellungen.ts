import { defaultSettings } from "../leerzustaende.js";
import { PERSONA_STYLE_IDS } from "../../i18n/locales.ts";
import { hasInboundNotice } from "../../i18n/inbound-notice.ts";
import { newId, tenantsOf } from "./grundlagen.js";
import type { MandantRef } from "./grundzugriffe.ts";
import { jetztDatum } from "../../utils/zeitquelle.ts";

type Einstellungen = Record<string, unknown>;
type Pruefung = (wert: unknown) => boolean;

export interface EinstellungenZustand {
  subIndex?: Record<string, string>;
  tenants?: MandantRef[];
}

interface Neuer {
  value: unknown;
}

function resolveOptionalEnumOverride(
  value: unknown,
  allowedValues: readonly string[],
): { accepted: boolean; value: string | null } {
  if (value === null || value === "") return { accepted: true, value: null };
  if (typeof value !== "string") return { accepted: false, value: null };
  const canonical = allowedValues.find((allowed) => allowed.toLowerCase() === value.toLowerCase());
  return canonical === undefined ? { accepted: false, value: null } : { accepted: true, value: canonical };
}

const OPTIONAL_ENUM_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  agentStyle: PERSONA_STYLE_IDS,
});

const FIELD_GUARDS: Readonly<Record<string, Pruefung>> = Object.freeze({ greeting: hasInboundNotice });

function neuerWert(key: string, value: unknown, allowed: Einstellungen): Neuer | null {
  const enumValues = OPTIONAL_ENUM_FIELDS[key];
  if (enumValues) {
    const override = resolveOptionalEnumOverride(value, enumValues);
    return override.accepted ? { value: override.value } : null;
  }
  if (typeof value !== typeof allowed[key]) return null;
  const guard = FIELD_GUARDS[key];
  return guard && !guard(value) ? null : { value };
}

export function einstellungenPatch(
  aktuell: Einstellungen,
  patch?: Einstellungen | null,
): { settings: Einstellungen; changed: string[] } {
  const allowed = defaultSettings();
  const changed: string[] = [];
  const settings = { ...aktuell };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!(key in allowed)) continue;
    const neu = neuerWert(key, value, allowed);
    if (!neu) continue;
    if (settings[key] !== neu.value) changed.push(key);
    settings[key] = neu.value;
  }
  return { settings, changed };
}

const subIndexOf = (state: EinstellungenZustand) => state.subIndex ?? {};

export function bindSubToTenant(state: EinstellungenZustand, sub: string | null, tenantId: string | null): void {
  if (!sub || !tenantId) return;
  (state.subIndex ??= {})[sub] = tenantId;
}

export function resolveTenant(state: EinstellungenZustand, idpSubject: string | null): string | null {
  if (!idpSubject) return null;
  const merged = subIndexOf(state)[idpSubject];
  if (merged) return merged;
  const tenant = tenantsOf(state).find((tenantEntry) => tenantEntry.idpSubject === idpSubject);
  return tenant ? tenant.id : null;
}

export function neueBenachrichtigung({
  title,
  body,
  reason = null,
}: {
  title: string;
  body: string;
  reason?: string | null;
}): { id: string; title: string; body: string; reason: string | null; at: string } {
  return { id: newId("nt"), title, body, reason, at: jetztDatum().toISOString() };
}
