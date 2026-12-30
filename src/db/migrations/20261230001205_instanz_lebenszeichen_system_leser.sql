SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Der Export der Wochensummen entscheidet damit, welcher Server sendet. Die Zeilenregel instanz_lebenszeichen_global gilt schon fuer alle Rollen.
GRANT SELECT (kennung, gemeldet_um) ON instanz_lebenszeichen TO hermes_system_leser;
