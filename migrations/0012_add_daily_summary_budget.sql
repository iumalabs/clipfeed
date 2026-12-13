CREATE TABLE IF NOT EXISTS daily_summary_budget (
  day TEXT PRIMARY KEY,
  used INTEGER NOT NULL CHECK (used >= 0)
);
