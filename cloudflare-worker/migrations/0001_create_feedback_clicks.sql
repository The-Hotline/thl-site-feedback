-- One row per feedback click. clicked_at is in UTC.
CREATE TABLE IF NOT EXISTS feedback_clicks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    clicked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    site TEXT NOT NULL,
    event TEXT NOT NULL,
    value TEXT NOT NULL,
    page TEXT NOT NULL
);
