-- reisebegleitung 0.22: Ereignisse für Betrachter (losgefahren, verspätet, angekommen) – schon gemeldete je Reise.
-- NULL = Reise nie mit Personen geteilt (dann prüft der Hintergrund-Lauf sie nicht).
ALTER TABLE journey_trips ADD COLUMN viewer_events TEXT;
