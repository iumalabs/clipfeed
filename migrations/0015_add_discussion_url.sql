-- Set when the page could not be read and the summary was written from its
-- Hacker News discussion instead.
ALTER TABLE articles ADD COLUMN discussion_url TEXT;
