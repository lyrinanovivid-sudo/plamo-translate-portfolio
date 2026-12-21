// Drizzle schema for PLaMo 翻訳.
//
// `translations` stores only translations the user actually made — in the
// UI or via the chat-callable `translate` action. No seeded rows.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const translations = sqliteTable("translations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceText: text("source_text").notNull(),
  translatedText: text("translated_text").notNull(),
  // "ja" when the source read as Japanese, "en" when it read as English /
  // other (the detector is Japanese-vs-not, mirroring translate.py).
  sourceLang: text("source_lang", { enum: ["ja", "en"] }).notNull(),
  targetLang: text("target_lang", { enum: ["ja", "en"] }).notNull(),
  totalSeconds: real("total_seconds").notNull(),
  sentenceCount: integer("sentence_count").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
