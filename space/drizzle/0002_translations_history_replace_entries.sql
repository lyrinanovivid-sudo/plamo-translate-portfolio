DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE translations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_text TEXT NOT NULL,
  translated_text TEXT NOT NULL,
  source_lang TEXT NOT NULL,
  target_lang TEXT NOT NULL,
  total_seconds REAL NOT NULL,
  sentence_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
