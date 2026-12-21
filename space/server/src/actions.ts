// Actions for PLaMo 翻訳.
//
// Translation runs on the local PLaMo 3 Translate 0.8B (GGUF Q4_K_M)
// served by llama.cpp's llama-server on this VM (127.0.0.1:8080). The
// HTTP calls live in server/src/privileged.ts behind privileged
// contracts; these handlers own detection, sentence splitting, joining,
// timing and history.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import { privileged } from "@space/privileged";
import * as schema from "./schema";

// --- Language detection + sentence splitting (mirrors translate.py) ---

const JP_RE = /[぀-ゟ゠-ヿ一-鿿]/;
const SENT_RE = /(?<=[。！？])\s*|(?<=[.!?])\s+(?=[A-Z0-9"'\u201C\u2018（(])/;

function detectTarget(text: string): { sourceLang: "ja" | "en"; targetLang: "ja" | "en" } {
  return JP_RE.test(text)
    ? { sourceLang: "ja", targetLang: "en" }
    : { sourceLang: "en", targetLang: "ja" };
}

function splitSentences(text: string): string[] {
  const parts = text
    .trim()
    .split(SENT_RE)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.length > 0 ? parts : [text.trim()];
}

function joinTranslated(parts: string[], targetLang: "ja" | "en"): string {
  return targetLang === "en" ? parts.join(" ") : parts.join("");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// --- Shared response shapes ---

const perSentence = z.object({
  source: z.string(),
  translated: z.string(),
  seconds: z.number(),
});

const translateResponse = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  translatedText: z.string(),
  sourceLang: z.enum(["ja", "en"]),
  targetLang: z.enum(["ja", "en"]),
  totalSeconds: z.number(),
  sentenceCount: z.number(),
  perSentence: z.array(perSentence),
});
type TranslateResponse = z.infer<typeof translateResponse>;

async function runTranslation(
  ctx: Ctx,
  text: string,
  save: boolean,
): Promise<TranslateResponse> {
  const trimmed = text.trim();
  const { sourceLang, targetLang } = detectTarget(trimmed);
  const sentences = splitSentences(trimmed);
  try {
    const batch = await ctx.executePrivileged(privileged.plamoTranslateBatch, {
      sentences,
      targetLang,
    });
    const per = sentences.map((source, i) => ({
      source,
      translated: batch.results[i]?.translated ?? "",
      seconds: round2(batch.results[i]?.seconds ?? 0),
    }));
    const translatedText = joinTranslated(
      per.map((p) => p.translated),
      targetLang,
    );
    const totalSeconds = round2(batch.totalSeconds);
    if (save) {
      const db = ctx.db<typeof schema>();
      await db.insert(schema.translations).values({
        sourceText: trimmed,
        translatedText,
        sourceLang,
        targetLang,
        totalSeconds,
        sentenceCount: sentences.length,
      });
      ctx.invalidateQueries();
    }
    return {
      ok: true,
      error: null,
      translatedText,
      sourceLang,
      targetLang,
      totalSeconds,
      sentenceCount: sentences.length,
      perSentence: per,
    };
  } catch (err) {
    return {
      ok: false,
      error: `翻訳サーバーに接続できませんでした。llama-server が起動していない可能性があります。（${err instanceof Error ? err.message : String(err)}）`,
      translatedText: "",
      sourceLang,
      targetLang,
      totalSeconds: 0,
      sentenceCount: sentences.length,
      perSentence: [],
    };
  }
}

const historyItem = z.object({
  id: z.number(),
  sourceText: z.string(),
  translatedText: z.string(),
  sourceLang: z.enum(["ja", "en"]),
  targetLang: z.enum(["ja", "en"]),
  totalSeconds: z.number(),
  sentenceCount: z.number(),
  createdAt: z.string(),
});

export const Actions = {
  translate: defineAction({
    description:
      "PLaMo翻訳で訳します。チャットで「PLaMo翻訳で訳して」と頼まれたらこのアクションで翻訳してください。日本語の文章は英語へ、それ以外は日本語へ自動判定し、このVM上の PLaMo 3 Translate 0.8B で文ごとに訳します。訳文・方向・所要秒数を返します。",
    request: z.object({
      text: z.string().min(1).max(20000),
    }),
    response: translateResponse,
    privileged: [privileged.plamoTranslateBatch],
    async handler(ctx, args): Promise<TranslateResponse> {
      return runTranslation(ctx, args.text, true);
    },
  }),

  translateSentence: defineAction({
    description:
      "1文だけを PLaMo 3 Translate で翻訳します（履歴には保存しません）。画面が長い文章を文ごとに順番に訳して逐次表示するために使います。",
    request: z.object({
      text: z.string().min(1).max(4000),
      targetLang: z.enum(["ja", "en"]),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      translated: z.string(),
      seconds: z.number(),
    }),
    privileged: [privileged.plamoTranslateBatch],
    async handler(ctx, args) {
      try {
        const batch = await ctx.executePrivileged(
          privileged.plamoTranslateBatch,
          { sentences: [args.text.trim()], targetLang: args.targetLang },
        );
        const first = batch.results[0];
        return {
          ok: true,
          error: null,
          translated: first?.translated ?? "",
          seconds: round2(first?.seconds ?? batch.totalSeconds),
        };
      } catch (err) {
        return {
          ok: false,
          error: `翻訳サーバーに接続できませんでした。（${err instanceof Error ? err.message : String(err)}）`,
          translated: "",
          seconds: 0,
        };
      }
    },
  }),

  saveTranslation: defineAction({
    description:
      "画面で文ごとに翻訳し終えた結果を履歴に保存します。",
    request: z.object({
      sourceText: z.string().min(1).max(20000),
      translatedText: z.string().min(1).max(20000),
      sourceLang: z.enum(["ja", "en"]),
      targetLang: z.enum(["ja", "en"]),
      totalSeconds: z.number().min(0),
      sentenceCount: z.number().int().min(1),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const result = await db
        .insert(schema.translations)
        .values({
          sourceText: args.sourceText,
          translatedText: args.translatedText,
          sourceLang: args.sourceLang,
          targetLang: args.targetLang,
          totalSeconds: round2(args.totalSeconds),
          sentenceCount: args.sentenceCount,
        })
        .returning({ id: schema.translations.id });
      const inserted = result[0];
      if (!inserted) throw new Error("saveTranslation: insert returned no rows");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  getStatus: defineAction({
    description:
      "PLaMo 翻訳サーバー（このVM上の llama-server）の稼働状態とモデル情報を返します。",
    request: z.object({}),
    response: z.object({
      online: z.boolean(),
      model: z.string(),
      detail: z.string(),
      modelLabel: z.string(),
      licenseSummary: z.string(),
    }),
    privileged: [privileged.plamoHealth],
    async handler(ctx) {
      let health: { online: boolean; model: string; detail: string };
      try {
        health = await ctx.executePrivileged(privileged.plamoHealth, {});
      } catch (err) {
        health = {
          online: false,
          model: "plamo-3-translate",
          detail: `状態確認に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      return {
        online: health.online,
        model: health.model,
        detail: health.detail,
        modelLabel:
          "PLaMo 3 Translate 0.8B · GGUF Q4_K_M · llama.cpp llama-server (このVM内)",
        licenseSummary:
          "PLaMo Community License: 個人・非商用（学術含む）は無償・事前登録不要。商用は直近事業年度の売上10億円以下なら事前登録で無償、それを超える場合は PFN との別途契約が必要です。",
      };
    },
  }),

  listHistory: defineAction({
    description: "最近の翻訳履歴を新しい順に返します。",
    request: z.object({
      limit: z.number().int().positive().max(50).default(50),
    }),
    response: z.object({ items: z.array(historyItem) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.translations)
        .orderBy(desc(schema.translations.id))
        .limit(args.limit);
      return {
        items: rows.map((row) => ({
          id: row.id,
          sourceText: row.sourceText,
          translatedText: row.translatedText,
          sourceLang: row.sourceLang,
          targetLang: row.targetLang,
          totalSeconds: row.totalSeconds,
          sentenceCount: row.sentenceCount,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  deleteHistoryItem: defineAction({
    description: "翻訳履歴の1件を削除します。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.translations)
        .where(eq(schema.translations.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  clearHistory: defineAction({
    description: "翻訳履歴をすべて削除します。",
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.translations);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
