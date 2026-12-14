-- reisebegleitung 0.15: Betrachtermodus – Reise direkt mit Personen der einbettenden App teilen (ohne Link).
-- viewer = Kennung der Person in der einbettenden App (z. B. Benutzer-ID); gültig wie Teilen-Links bis 2 h nach der Ankunft.
CREATE TABLE IF NOT EXISTS journey_grants (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  trip_id TEXT NOT NULL,
  viewer TEXT NOT NULL,
  viewer_label TEXT NOT NULL DEFAULT '', -- Name des Empfängers (nur für den Teilenden sichtbar)
  shared_by TEXT,                        -- Anzeigename des Teilenden (für den Empfänger)
  created_at TEXT NOT NULL,
  UNIQUE (scope, trip_id, viewer)
);
CREATE INDEX IF NOT EXISTS journey_grants_viewer ON journey_grants(viewer);
