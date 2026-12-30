SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Mit Kundenbezug, aber ohne Kundenregel
COMMENT ON TABLE leitungsplatz IS 'Offen: Unter einer gemeinsamen Sperre zählt Hermes die Plätze aller Kunden und belegt in derselben Transaktion. Enthält nur Kennungen, Anbieter, Richtung und Ablauf.';
COMMENT ON TABLE anrufstart_marker IS 'Offen: Die erste Telnyx-Meldung kennt ihren Kunden noch nicht, Hermes findet ihn erst über diese Tabelle. Enthält nur Kennungen, Zeiten und einen Hash der beiden Nummern.';
COMMENT ON TABLE platform_number_use IS 'Offen: Nummern des Betreibers, auch ohne Kunden. Der Trigger number_platform_binding_guard muss jede Bindung sehen, damit keine Nummer freigegeben oder gesperrt wird, die der Betreiber noch benutzt.';
COMMENT ON TABLE stripe_kunde_abgleich IS 'Offen: Der Schlüssel ist die Stripe-Kennung. Die Meldung wird gespeichert, bevor der Kunde bekannt ist.';
COMMENT ON TABLE texte_erzeugt IS 'Offen: Übersetzungen fester Oberflächentexte, für alle Kunden gleich. Kein Kundeninhalt.';
COMMENT ON TABLE tenant IS 'Offen: Anmeldung und Stripe-Meldungen lesen hier, um den Kunden erst zu bestimmen.';
COMMENT ON TABLE account IS 'Offen: Die Anmeldung findet hier über die Anmeldekennung erst den Kunden.';
COMMENT ON TABLE session IS 'Offen: Eine Anfrage findet hier über ihre Sitzung erst den Kunden.';
COMMENT ON TABLE audit_log IS 'Offen: Prüfprotokoll des Betreibers, auch für Einträge ohne Kunden. Hermes schreibt nur hinein und liest es nie.';
COMMENT ON TABLE widerruf IS 'Offen: Ein Widerruf kommt ohne Anmeldung über die Website, einen Kunden gibt es dabei nicht.';
COMMENT ON TABLE kundenwunsch IS 'Offen: Ein Wunsch kommt ohne Anmeldung über die Website, einen Kunden gibt es dabei nicht. Lesen kann ihn nur der Betreiber.';

-- Ohne Kundenspalte
COMMENT ON TABLE anrufstart_fehler IS 'Offen: Kein Kunde in der Zeile. Nur der Fehlergrund zum Hash einer Gesprächskennung, wer sie nicht kennt, findet nichts.';
COMMENT ON TABLE cookie_consent_log IS 'Offen: Cookie-Entscheidungen von Besuchern der Website unter einer zufälligen Kennung, ohne Kunden.';
COMMENT ON TABLE instanz_lebenszeichen IS 'Offen: Lebenszeichen der Hermes-Server, ohne Kundenbezug.';
COMMENT ON TABLE kundenkennzahl IS 'Offen: Wochensummen über alle Kunden, ohne einzelnen Kunden.';
COMMENT ON TABLE login_bremse IS 'Offen: Zählt Versuche, bevor jemand angemeldet ist. Der Schlüssel ist ein HMAC.';
COMMENT ON TABLE outage_alert IS 'Offen: Störungen der ganzen Plattform und wann sie gemeldet wurden, ohne Kundenbezug.';
COMMENT ON TABLE platform_anrufpause IS 'Offen: Ein einziger Schalter des Betreibers für alle Kunden.';
COMMENT ON TABLE platform_tts_usage IS 'Offen: Ein einziger Zeichenzähler für das gemeinsame ElevenLabs-Konto.';
COMMENT ON TABLE schema_migrations IS 'Offen: Liste der angewendeten Migrationen, ohne Kundenbezug.';
COMMENT ON TABLE stripe_ereignis_register IS 'Offen: Sperre je Stripe-Schlüssel zwischen den Hermes-Servern. Sie wird genommen, bevor der Kunde bekannt ist.';
COMMENT ON TABLE telnyx_preis IS 'Offen: Preisliste von Telnyx, für alle Kunden gleich.';
COMMENT ON TABLE telnyx_preisliste IS 'Offen: Stand der geladenen Telnyx-Preisliste, für alle Kunden gleich.';
COMMENT ON TABLE tts_ablage IS 'Offen: Der Anbieter holt einen gesprochenen Satz ohne Anmeldung ab. Hermes sucht nur über den Hash eines zufälligen Tokens, und die Zeile läuft ab.';
COMMENT ON TABLE webhook_zustellung IS 'Offen: Erkennt doppelt zugestellte Webhooks, bevor der Kunde bekannt ist. Der Schlüssel ist ein HMAC, der Antwortkörper ist verschlüsselt.';
