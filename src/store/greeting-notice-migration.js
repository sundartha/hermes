import { localeFor } from "../i18n/locales.ts";
import { withInboundNotice } from "../i18n/inbound-notice.ts";
import { STARTSPRACHE } from "../konfiguration/standardsprache.ts";

export function backfillGreetingNotices(s) {
  const changed = [];
  for (const [tenantId, settings] of Object.entries(s.settings || {})) {
    if (typeof settings?.greeting !== "string") continue;
    const notice = localeFor(STARTSPRACHE).inboundNotice;
    const next = withInboundNotice(settings.greeting, notice);
    if (next === settings.greeting) continue;
    settings.greeting = next;
    changed.push(tenantId);
  }
  return changed;
}
