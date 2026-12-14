CREATE TABLE article_ranking_feedback (
  article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  owner_sub TEXT NOT NULL,
  relevant INTEGER NOT NULL CHECK (relevant IN (0, 1)),
  topic TEXT,
  notes TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (article_id, owner_sub)
);
