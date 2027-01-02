# Hermes: reviewer access / Reviewer-Zugang

The English part is the version for the OpenAI review. The German part below has the same
content; no restriction or caveat is missing from either version. Every statement about Hermes
names the code location it rests on (`file#name`: the function, constant, object key or call
of that name in the file; listed again in the machine-readable anchor block at the end).
Statements about the sign-in provider are operator commitments, not code facts, and are marked
as such.

## English

### 1. What OpenAI requires

> "When submitting a plugin with an authenticated MCP server, provide a login and password for a fully featured demo account that includes sample data. Plugins that require additional login steps, such as a new account sign-up or 2FA through an inaccessible account, will be rejected."
> Source: https://developers.openai.com/plugins/app-guidelines

> "For servers requiring authentication, our review team must be able to log into a demo account with no further configuration required."
> Source: https://developers.openai.com/plugins/deploy/app-review

> "Ensure that the provided URL and credentials are correct, do not feature MFA (including requiring SMS codes, login through systems that require SMS, email or other verification schemes)."
> Source: https://developers.openai.com/plugins/deploy/app-review

> "Ensure that the provided credentials can be used to log in successfully (test them outside any company networks, local area networks, or other internal networks)."
> Source: https://developers.openai.com/plugins/deploy/app-review

> "Confirm that the credentials have not expired."
> Source: https://developers.openai.com/plugins/deploy/app-review

> "Test account or fixture data required to reproduce it."
> Source: https://developers.openai.com/plugins/deploy/submission

> "Use test cases that reviewers can run without internal context. If your plugin requires authentication, make sure the provided demo credentials can complete each test without MFA, SMS, email confirmation, or private-network access."
> Source: https://developers.openai.com/plugins/deploy/submission

> "Reviewer credentials work without MFA, email confirmation, SMS confirmation, or private-network access."
> Source: https://developers.openai.com/plugins/deploy/submission

> "Reviewer-ready demo credentials when the server uses OAuth."
> Source: https://developers.openai.com/plugins/deploy/submission-errors

### 2. Credentials

| Field | Value |
|---|---|
| Email | `<REVIEWER_EMAIL>` |
| Password | `<REVIEWER_PASSWORD>` |
| MCP server URL | `<MCP_SERVER_URL>` |
| Test target number | `<TEST_TARGET_NUMBER>` |

The values are entered in the submission form, not in this document.

### 3. Login path

Hermes authenticates the MCP connection with OAuth only. The sign-in page, the password check,
MFA and email verification belong to the external authorization server (identity provider), not
to Hermes; Hermes itself has no password login and no MFA step for this path.

1. Add the connector with `<MCP_SERVER_URL>`. A request without a token is answered with HTTP 401
   and a `WWW-Authenticate` challenge (src/kundenkonto/auth.ts#verifyOauth, src/kundenkonto/auth.ts#sendBearerChallenge).
2. The client reads the protected resource metadata at `/.well-known/oauth-protected-resource`
   (src/kundenkonto/auth.ts#app.get("/.well-known/oauth-protected-resource")). It names the authorization server in `authorization_servers`
   (src/kundenkonto/auth.ts#doc.authorization_servers) and the scopes `openid email offline_access` (src/kundenkonto/auth.ts#OAUTH_SCOPES).
3. Sign in at that authorization server with `<REVIEWER_EMAIL>` and `<REVIEWER_PASSWORD>`.
   Operator commitment, not a code fact: the operator has set up this account at the provider
   with a verified email address and without MFA, and has tested the sign-in from outside any
   company network.
4. The client sends the issued access token. Hermes checks signature, issuer, audience, the
   required expiry claim and the required scopes (src/kundenkonto/auth.ts#verifyOauth), then takes the account
   identity from the `sub` claim (src/kundenkonto/auth.ts#verifyOauth).
5. Hermes looks up the existing Hermes account for that identity (src/kundenkonto/request-tenant.ts#makeRequestTenant.mandantAufloesen,
   src/kundenkonto/mandant-zu-anmeldung.ts#mandantZuAnmeldung). The account is connected; no further step follows. Operator
   commitment, not a code fact: the identity in the access token is the same as for the web
   sign-up of the reviewer account; the operator checks this with exactly these credentials
   before submission.

### 4. What happens on first connection

- Operator commitment: the reviewer account already exists and is active with a paid
  subscription and payment-card verification. The operator created it once, with an email address
  not linked to any other Hermes account, through the regular Hermes web sign-up (the web
  login creates an account only for a verified email address, src/kundenkonto/workos-anmeldung.ts#claimsFromPayload,
  src/kundenkonto/konten-ablage.ts#makeAccounts.upsertOnFirstLogin; a new account starts suspended, src/kundendaten/stammdaten.ts#KUNDE_ANLEGEN_SQL) and then took out a
  regular subscription. Only the paid activation sets the verification level and requests a
  phone number (src/billing/activation.ts#activatePaidTenant).
- Connecting through ChatGPT only reads: the lookup in step 5 never creates an account and never
  requests a phone number (src/kundenkonto/request-tenant.ts#makeRequestTenant.mandantAufloesen, src/kundenkonto/mandant-zu-anmeldung.ts#mandantZuAnmeldung).
- If no Hermes account matched the identity, every tool call would return the error "No Hermes
  account is linked to this login" with a sign-in challenge (src/mcp/routen/mcp.ts#router.post("/mcp"),
  src/mcp/mcp-no-tenant.ts#NO_TENANT_DESCRIPTION). This is not expected for the reviewer account, because the operator
  checks the connection with exactly these credentials before submission.

### 5. Sample data

The account contains three finished incoming example calls and their open action items. The
tool `list_calls` shows the calls with summary (src/mcp/mcp-tools.ts#uiTool("list_calls")); the tool
`list_action_items` shows the open items (src/mcp/mcp-tools.ts#uiTool("list_action_items")).

<!-- SEED-EN-BEGIN -->
- Incoming call from +12025550142: A caller from a dental practice asked to move a check-up appointment from Tuesday to Thursday afternoon.
  - Action item: Confirm the new dental check-up time for Thursday afternoon.
- Incoming call from +12025550187: A bike repair shop called to say the repair is finished and the bike can be picked up until 6 pm.
  - Action item: Pick up the bike from the repair shop before 6 pm.
- Incoming call from +12025550163: A neighbor called about the shared garden cleanup on Saturday morning and asked whether you can join.
  - Action item: Reply to the neighbor about joining the garden cleanup on Saturday.
  - Action item: Bring gardening gloves to the cleanup.
<!-- SEED-EN-END -->

The caller numbers are fictional (reserved example range +1 202 555 0100 to 0199). Please do not
call them.

These example entries are not recorded conversations. They show a summary and open action items,
but no transcript lines, and `get_call_status` reports a duration of 0 seconds for them, because
the entries are created as already finished (scripts/lib/reviewer-demo-seed.mjs#createEndedInboundCall,
src/mcp/mcp-tools.ts#pickCallStatus.duration_s, src/mcp/mcp-tools.ts#pickCallStatus.last_transcript_lines).

The tool `check_inbox` returns an empty inbox in this account unless a real incoming call has
reached the account's phone number. It lists only incoming calls that the live call handling has
finished and marked for the inbox (src/anrufe/call-finish.ts#finishCall,
src/posteingang/abruf-sql.ts#abrufen). The example calls were not created by the live call handling; they
appear in `list_calls` only, not in `check_inbox`.

### 6. Same safeguards as every customer

The reviewer account has no exception from any safeguard; it is a regular customer account.
Operator commitment: no administrator override is set for this account. Every outgoing call passes the same server-side checks as for every customer:

- a global emergency stop for all outgoing calls (src/anrufe/outbound-gates.ts#gate "outbound_frozen");
- an active subscription and payment-card verification (src/anrufe/outbound-gates.ts#kycGateError,
  src/anrufe/outbound-gates.ts#allowlistError);
- a limit of calls per hour and a limit of repeated calls to the same number
  (src/anrufe/outbound-gates.ts#tenantHourReached, src/anrufe/outbound-gates.ts#perTargetCapReached);
- a denylist and a country check for the destination (src/anrufe/outbound-gates.ts#numberGateError);
- a per-account cost limit (src/anrufe/outbound-gates.ts#tenantBudgetDenial);
- a maximum call duration (src/anrufe/outbound-gates.ts#gate "compute_reserve").

There is no confirmation step: `place_call` starts the call as soon as it is called, and its
description says that it is meant for a call the user has asked for
(src/mcp/beschreibungen.ts#PLACE_CALL_DESCRIPTION). The server instructions tell the model to place
calls only when the user asks for them (src/mcp/mcp-server-info.ts#CALL_PURPOSE_RULE). The checks above run before every call.

### 7. Test calls

Please place test calls only to `<TEST_TARGET_NUMBER>`. Hermes does not technically restrict the
reviewer account to this number; only the safeguards in section 6 apply, exactly as for every
customer. Calls to other numbers reach real people.

### 8. Expiry

The example calls follow the regular retention period for finished calls
(src/anrufdaten/anrufe-loeschen-sql.ts#ABGELAUFEN.anrufe) and disappear after it. The operator runs the example-data setup
again shortly before submission and during a long review; this re-creates only example calls
that have already disappeared and does not extend the retention of existing ones. The operator
keeps the subscription of the reviewer account active so the credentials do not expire.

## Deutsch

### 1. Was OpenAI verlangt

Die Anforderungen im englischen Original, woertlich:

> "When submitting a plugin with an authenticated MCP server, provide a login and password for a fully featured demo account that includes sample data. Plugins that require additional login steps, such as a new account sign-up or 2FA through an inaccessible account, will be rejected."
> Quelle: https://developers.openai.com/plugins/app-guidelines

> "For servers requiring authentication, our review team must be able to log into a demo account with no further configuration required."
> Quelle: https://developers.openai.com/plugins/deploy/app-review

> "Ensure that the provided URL and credentials are correct, do not feature MFA (including requiring SMS codes, login through systems that require SMS, email or other verification schemes)."
> Quelle: https://developers.openai.com/plugins/deploy/app-review

> "Ensure that the provided credentials can be used to log in successfully (test them outside any company networks, local area networks, or other internal networks)."
> Quelle: https://developers.openai.com/plugins/deploy/app-review

> "Confirm that the credentials have not expired."
> Quelle: https://developers.openai.com/plugins/deploy/app-review

> "Test account or fixture data required to reproduce it."
> Quelle: https://developers.openai.com/plugins/deploy/submission

> "Use test cases that reviewers can run without internal context. If your plugin requires authentication, make sure the provided demo credentials can complete each test without MFA, SMS, email confirmation, or private-network access."
> Quelle: https://developers.openai.com/plugins/deploy/submission

> "Reviewer credentials work without MFA, email confirmation, SMS confirmation, or private-network access."
> Quelle: https://developers.openai.com/plugins/deploy/submission

> "Reviewer-ready demo credentials when the server uses OAuth."
> Quelle: https://developers.openai.com/plugins/deploy/submission-errors

### 2. Zugangsdaten

| Feld | Wert |
|---|---|
| E-Mail | `<REVIEWER_EMAIL>` |
| Passwort | `<REVIEWER_PASSWORD>` |
| MCP-Server-URL | `<MCP_SERVER_URL>` |
| Test-Zielnummer | `<TEST_TARGET_NUMBER>` |

Die Werte stehen im Einreichungsformular, nicht in diesem Dokument.

### 3. Login-Pfad

Hermes authentifiziert die MCP-Verbindung ausschliesslich ueber OAuth. Anmeldemaske,
Passwortpruefung, MFA und E-Mail-Bestaetigung gehoeren zum externen Autorisierungsserver
(Identitaetsanbieter), nicht zu Hermes; Hermes selbst hat auf diesem Weg keinen Passwort-Login
und keinen MFA-Schritt.

1. Den Connector mit `<MCP_SERVER_URL>` hinzufuegen. Eine Anfrage ohne Token beantwortet Hermes
   mit HTTP 401 und einer `WWW-Authenticate`-Challenge (src/kundenkonto/auth.ts#verifyOauth, src/kundenkonto/auth.ts#sendBearerChallenge).
2. Der Client liest die Protected Resource Metadata unter `/.well-known/oauth-protected-resource`
   (src/kundenkonto/auth.ts#app.get("/.well-known/oauth-protected-resource")). Sie nennen den Autorisierungsserver in `authorization_servers`
   (src/kundenkonto/auth.ts#doc.authorization_servers) und die Scopes `openid email offline_access` (src/kundenkonto/auth.ts#OAUTH_SCOPES).
3. Beim Autorisierungsserver mit `<REVIEWER_EMAIL>` und `<REVIEWER_PASSWORD>` anmelden.
   Zusage des Betreibers, keine Code-Tatsache: der Betreiber hat dieses Konto beim Anbieter mit
   verifizierter E-Mail-Adresse und ohne MFA eingerichtet und die Anmeldung von ausserhalb jedes
   Firmennetzes geprueft.
4. Der Client sendet das ausgestellte Access-Token. Hermes prueft Signatur, Aussteller,
   Zielgruppe, den Pflicht-Ablaufclaim und die Pflicht-Scopes (src/kundenkonto/auth.ts#verifyOauth) und entnimmt die
   Kontoidentitaet dem `sub`-Claim (src/kundenkonto/auth.ts#verifyOauth).
5. Hermes sucht das bestehende Hermes-Konto zu dieser Identitaet (src/kundenkonto/request-tenant.ts#makeRequestTenant.mandantAufloesen,
   src/kundenkonto/mandant-zu-anmeldung.ts#mandantZuAnmeldung). Das Konto ist verbunden; es folgt kein weiterer Schritt. Zusage
   des Betreibers, keine Code-Tatsache: die Identitaet im Access-Token ist dieselbe wie bei der
   Web-Anmeldung des Reviewer-Kontos; der Betreiber prueft das vor der Einreichung mit genau
   diesen Zugangsdaten.

### 4. Was bei der ersten Verbindung passiert

- Zusage des Betreibers: das Reviewer-Konto existiert bereits und ist mit bezahltem Abo und
  Kartenverifikation aktiv. Der Betreiber hat es einmal, mit einer E-Mail-Adresse, die keinem
  anderen Hermes-Konto zugeordnet ist, ueber die regulaere Hermes-Web-Anmeldung angelegt (der Web-Login
  legt ein Konto nur fuer eine verifizierte E-Mail-Adresse an, src/kundenkonto/workos-anmeldung.ts#claimsFromPayload,
  src/kundenkonto/konten-ablage.ts#makeAccounts.upsertOnFirstLogin; ein neues Konto startet gesperrt, src/kundendaten/stammdaten.ts#KUNDE_ANLEGEN_SQL) und danach ein
  regulaeres Abo abgeschlossen. Erst die bezahlte Aktivierung setzt die Verifikationsstufe und
  fordert eine Telefonnummer an (src/billing/activation.ts#activatePaidTenant).
- Die Verbindung ueber ChatGPT liest nur: die Suche aus Schritt 5 legt nie ein Konto an und
  fordert nie eine Telefonnummer an (src/kundenkonto/request-tenant.ts#makeRequestTenant.mandantAufloesen, src/kundenkonto/mandant-zu-anmeldung.ts#mandantZuAnmeldung).
- Passte kein Hermes-Konto zur Identitaet, lieferte jeder Werkzeugaufruf den Fehler "No Hermes
  account is linked to this login" mit einer Anmelde-Challenge (src/mcp/routen/mcp.ts#router.post("/mcp"),
  src/mcp/mcp-no-tenant.ts#NO_TENANT_DESCRIPTION). Beim Reviewer-Konto ist das nicht zu erwarten, weil der Betreiber
  die Verbindung vor der Einreichung mit genau diesen Zugangsdaten prueft.

### 5. Beispieldaten

Das Konto enthaelt drei beendete eingehende Beispielanrufe und ihre offenen Action Items. Das
Werkzeug `list_calls` zeigt die Anrufe mit Zusammenfassung (src/mcp/mcp-tools.ts#uiTool("list_calls")); das Werkzeug
`list_action_items` zeigt die offenen Eintraege (src/mcp/mcp-tools.ts#uiTool("list_action_items")). Die Texte sind
englisch, so wie sie im Konto stehen:

<!-- SEED-DE-BEGIN -->
- Eingehender Anruf von +12025550142: A caller from a dental practice asked to move a check-up appointment from Tuesday to Thursday afternoon.
  - Action Item: Confirm the new dental check-up time for Thursday afternoon.
- Eingehender Anruf von +12025550187: A bike repair shop called to say the repair is finished and the bike can be picked up until 6 pm.
  - Action Item: Pick up the bike from the repair shop before 6 pm.
- Eingehender Anruf von +12025550163: A neighbor called about the shared garden cleanup on Saturday morning and asked whether you can join.
  - Action Item: Reply to the neighbor about joining the garden cleanup on Saturday.
  - Action Item: Bring gardening gloves to the cleanup.
<!-- SEED-DE-END -->

Die Anrufer-Nummern sind fiktiv (reservierter Beispielbereich +1 202 555 0100 bis 0199). Bitte
nicht anrufen.

Diese Beispieleintraege sind keine aufgezeichneten Gespraeche. Sie zeigen eine Zusammenfassung und
offene Action Items, aber keine Transkriptzeilen, und `get_call_status` meldet fuer sie eine Dauer
von 0 Sekunden, weil die Eintraege bereits als beendet angelegt werden
(scripts/lib/reviewer-demo-seed.mjs#createEndedInboundCall, src/mcp/mcp-tools.ts#pickCallStatus.duration_s, src/mcp/mcp-tools.ts#pickCallStatus.last_transcript_lines).

Das Werkzeug `check_inbox` liefert in diesem Konto einen leeren Posteingang, solange kein echter
eingehender Anruf die Telefonnummer des Kontos erreicht hat. Es listet nur eingehende Anrufe, die
die Live-Anrufverarbeitung beendet und fuer den Posteingang markiert hat
(src/anrufe/call-finish.ts#finishCall, src/posteingang/abruf-sql.ts#abrufen). Die Beispielanrufe sind nicht ueber
die Live-Anrufverarbeitung entstanden; sie erscheinen nur in `list_calls`, nicht in `check_inbox`.

### 6. Dieselben Sicherungen wie fuer jeden Kunden

Das Reviewer-Konto hat keine Ausnahme von irgendeiner Sicherung; es ist ein regulaeres
Kundenkonto. Zusage des Betreibers: fuer dieses Konto ist keine Administrator-Ausnahme gesetzt.
Jeder ausgehende Anruf durchlaeuft dieselben serverseitigen Pruefungen wie bei
jedem Kunden:

- ein globaler Notaus fuer alle ausgehenden Anrufe (src/anrufe/outbound-gates.ts#gate "outbound_frozen");
- ein aktives Abo und eine Kartenverifikation (src/anrufe/outbound-gates.ts#kycGateError,
  src/anrufe/outbound-gates.ts#allowlistError);
- ein Limit fuer Anrufe pro Stunde und ein Limit fuer wiederholte Anrufe an dieselbe Nummer
  (src/anrufe/outbound-gates.ts#tenantHourReached, src/anrufe/outbound-gates.ts#perTargetCapReached);
- eine Sperrliste und eine Laenderpruefung fuer das Ziel (src/anrufe/outbound-gates.ts#numberGateError);
- eine Kostendecke je Konto (src/anrufe/outbound-gates.ts#tenantBudgetDenial);
- eine maximale Gespraechsdauer (src/anrufe/outbound-gates.ts#gate "compute_reserve").

Es gibt keinen Bestaetigungsschritt: `place_call` startet den Anruf, sobald es aufgerufen wird, und
seine Beschreibung sagt, dass es fuer einen Anruf gedacht ist, den der Nutzer verlangt hat
(src/mcp/beschreibungen.ts#PLACE_CALL_DESCRIPTION). Die Server-Anweisungen weisen das Modell an, nur
anzurufen, wenn der Nutzer es verlangt (src/mcp/mcp-server-info.ts#CALL_PURPOSE_RULE). Die Pruefungen oben laufen vor jedem Anruf.

### 7. Testanrufe

Testanrufe bitte nur an `<TEST_TARGET_NUMBER>`. Hermes beschraenkt das Reviewer-Konto technisch
nicht auf diese Nummer; es gelten nur die Sicherungen aus Abschnitt 6, genau wie fuer jeden
Kunden. Anrufe an andere Nummern erreichen echte Menschen.

### 8. Ablauf

Die Beispielanrufe folgen der regulaeren Aufbewahrungsfrist fuer beendete Anrufe
(src/anrufdaten/anrufe-loeschen-sql.ts#ABGELAUFEN.anrufe) und verschwinden danach. Der Betreiber laesst die Einrichtung der
Beispieldaten kurz vor der Einreichung und waehrend eines langen Reviews erneut laufen; das legt
nur schon verschwundene Beispielanrufe neu an und verlaengert die Aufbewahrung vorhandener nicht.
Der Betreiber haelt das Abo des Reviewer-Kontos aktiv, damit die Zugangsdaten nicht ablaufen.

## Anker (maschinenlesbar)

<!-- ANKER-BEGIN
src/kundenkonto/auth.ts#OAUTH_SCOPES | export const OAUTH_SCOPES = Object.freeze(["openid", "email", "offline_access"]);
src/kundenkonto/auth.ts#sendBearerChallenge | res.set("WWW-Authenticate", challenge);
src/kundenkonto/auth.ts#verifyOauth | deny401(res, "Kein Token");
src/kundenkonto/auth.ts#verifyOauth | requiredClaims: ["exp"],
src/kundenkonto/auth.ts#verifyOauth | Object.assign(req, { auth: { sub, email: nichtLeererString(email), claims: payload } });
src/kundenkonto/auth.ts#doc.authorization_servers | authorization_servers: authorizationServers,
src/kundenkonto/auth.ts#app.get("/.well-known/oauth-protected-resource") | app.get("/.well-known/oauth-protected-resource", (_q, res) => res.json(doc()));
src/kundenkonto/request-tenant.ts#makeRequestTenant.mandantAufloesen | aufgeloest.set(req, await mandantZuAnmeldung(anmeldung, { geprueft: Boolean(req.auth?.sub) }));
src/kundenkonto/mandant-zu-anmeldung.ts#mandantZuAnmeldung | return async function mandantZuAnmeldung(sub, { geprueft = false } = {}) {
src/kundenkonto/workos-anmeldung.ts#claimsFromPayload | const email = payload.email_verified === true ? (payload.email ?? null) : null;
src/kundenkonto/konten-ablage.ts#makeAccounts.upsertOnFirstLogin | throw new Error("login rejected: verified email required");
src/kundendaten/stammdaten.ts#KUNDE_ANLEGEN_SQL | VALUES ($1, '${TENANT_STATUS.SUSPENDED}', $2, $3, $4)
src/billing/activation.ts#activatePaidTenant | store.setKycLevel(tenant, KYC_LEVEL.CARD);
src/billing/activation.ts#activatePaidTenant | const provisioned = await provisionAfterSetupFeeExemptionSync({ store, billing, provision, tenant });
src/mcp/routen/mcp.ts#router.post("/mcp") | const register = scopedTenant === TENANT_REJECT ? registerNoTenantStubs : registerTools;
src/mcp/mcp-no-tenant.ts#NO_TENANT_DESCRIPTION | const NO_TENANT_DESCRIPTION = "No Hermes account is linked to this login";
src/mcp/mcp-tools.ts#uiTool("list_calls") | "list_calls",
src/mcp/mcp-tools.ts#uiTool("list_action_items") | "list_action_items",
scripts/lib/reviewer-demo-seed.mjs#createEndedInboundCall | store.setCallEndedAt(call.id, ENDED_STATUS, endedAtIso);
src/mcp/mcp-tools.ts#pickCallStatus.duration_s | duration_s: durationS(c),
src/mcp/mcp-tools.ts#pickCallStatus.last_transcript_lines | last_transcript_lines: c.transcript
src/anrufe/outbound-gates.ts#gate "outbound_frozen" | name: "outbound_frozen",
src/anrufe/outbound-gates.ts#kycGateError | function kycGateError(tenantId) {
src/anrufe/outbound-gates.ts#allowlistError | function allowlistError(to, { profile, tenantId }) {
src/anrufe/outbound-gates.ts#tenantHourReached | function tenantHourReached(profile, tenantId) {
src/anrufe/outbound-gates.ts#perTargetCapReached | function perTargetCapReached(tenantId, to) {
src/anrufe/outbound-gates.ts#numberGateError | grund: "denylist",
src/anrufe/outbound-gates.ts#numberGateError | grund: "land",
src/anrufe/outbound-gates.ts#tenantBudgetDenial | grund: "budget_tenant",
src/anrufe/outbound-gates.ts#gate "compute_reserve" | ctx.maxDur = brakeSecondsFor(
src/mcp/beschreibungen.ts#PLACE_CALL_DESCRIPTION | there is no confirmation step
src/anrufe/call-finish.ts#bewerte | store.markInboxEntry(call.id, inboxWorthy);
src/posteingang/abruf-sql.ts#OFFEN_BEDINGUNG | inbox_entry_at IS NOT NULL AND ($2 OR inbox_seen_at IS NULL)
src/anrufdaten/anrufe-loeschen-sql.ts#ABGELAUFEN.anrufe | anrufe: `status <> 'active' AND ended_at < $3 COLLATE "C"`,
ANKER-END -->
