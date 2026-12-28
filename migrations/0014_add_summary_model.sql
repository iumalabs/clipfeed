-- The model that wrote the current summary, e.g. "openai/gpt-6-luna". Null for
-- articles summarized before this column existed.
ALTER TABLE articles ADD COLUMN summary_model TEXT;
