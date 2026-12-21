import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type HistoryItem = ApiResponse<typeof api, "listHistory">["items"][number];
type Lang = "ja" | "en";

const JP_RE = /[぀-ゟ゠-ヿ一-鿿]/;
const SENT_RE = /(?<=[。！？])\s*|(?<=[.!?])\s+(?=[A-Z0-9"'\u201C\u2018（(])/;

function detect(text: string): { sourceLang: Lang; targetLang: Lang } {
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

function langLabel(lang: Lang): string {
  return lang === "ja" ? "日本語" : "English";
}

interface DoneSentence {
  source: string;
  translated: string;
  seconds: number;
}

export function App() {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [done, setDone] = useState<DoneSentence[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [finalSeconds, setFinalSeconds] = useState<number | null>(null);
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const runIdRef = useRef(0);
  const startRef = useRef(0);
  const lastTranslatedRef = useRef("");

  const status = useQuery({
    queryKey: ["plamo-status"],
    queryFn: () => api.getStatus({}),
    staleTime: 30000,
  });

  const history = useQuery({
    queryKey: ["plamo-history"],
    queryFn: () => api.listHistory({ limit: 50 }),
  });

  // Live elapsed timer while a translation is running.
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setLiveSeconds((Date.now() - startRef.current) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [running]);

  const translatedText =
    done.length === 0
      ? ""
      : (() => {
          const target = detect(input).targetLang;
          const parts = done.map((d) => d.translated);
          return target === "en" ? parts.join(" ") : parts.join("");
        })();

  async function startTranslation(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    const runId = ++runIdRef.current;
    const { sourceLang, targetLang } = detect(trimmed);
    const sentences = splitSentences(trimmed);
    setDone([]);
    setError(null);
    setCopied(false);
    setFinalSeconds(null);
    setShowBreakdown(false);
    setRunning(true);
    setProgress({ current: 0, total: sentences.length });
    startRef.current = Date.now();
    setLiveSeconds(0);

    const results: DoneSentence[] = [];
    let total = 0;
    try {
      for (let i = 0; i < sentences.length; i++) {
        if (runIdRef.current !== runId) return; // superseded by newer input
        const sentence = sentences[i] ?? "";
        setProgress({ current: i + 1, total: sentences.length });
        const res = await api.translateSentence({ text: sentence, targetLang });
        if (runIdRef.current !== runId) return;
        if (!res.ok) {
          setError(res.error ?? "翻訳に失敗しました。");
          setRunning(false);
          setProgress(null);
          return;
        }
        results.push({ source: sentence, translated: res.translated, seconds: res.seconds });
        total += res.seconds;
        setDone([...results]);
      }
      const joined =
        targetLang === "en"
          ? results.map((r) => r.translated).join(" ")
          : results.map((r) => r.translated).join("");
      const totalRounded = Math.round(total * 100) / 100;
      setFinalSeconds(totalRounded);
      lastTranslatedRef.current = trimmed;
      // Persist to history (fire and forget; list refetches on invalidate).
      try {
        await api.saveTranslation({
          sourceText: trimmed,
          translatedText: joined,
          sourceLang,
          targetLang,
          totalSeconds: totalRounded,
          sentenceCount: sentences.length,
        });
        void queryClient.invalidateQueries({ queryKey: ["plamo-history"] });
      } catch {
        // History save failing must not hide a successful translation.
      }
    } catch (err) {
      if (runIdRef.current !== runId) return;
      setError(
        `翻訳サーバーに接続できませんでした。（${err instanceof Error ? err.message : String(err)}）`,
      );
    } finally {
      if (runIdRef.current === runId) {
        setRunning(false);
        setProgress(null);
      }
    }
  }

  // Auto-translate: debounce after typing/pasting stops.
  useEffect(() => {
    const trimmed = input.trim();
    if (!trimmed) {
      runIdRef.current++;
      setDone([]);
      setError(null);
      setFinalSeconds(null);
      setRunning(false);
      setProgress(null);
      lastTranslatedRef.current = "";
      return;
    }
    if (trimmed === lastTranslatedRef.current) return;
    const id = window.setTimeout(() => {
      void startTranslation(trimmed);
    }, 700);
    return () => window.clearTimeout(id);
    // startTranslation is stable enough for this debounce use.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);

  async function handleCopy() {
    if (!translatedText) return;
    try {
      await navigator.clipboard.writeText(translatedText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for webviews without clipboard permission.
      const ta = document.createElement("textarea");
      ta.value = translatedText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  }

  function loadHistoryItem(item: HistoryItem) {
    runIdRef.current++;
    lastTranslatedRef.current = item.sourceText;
    setInput(item.sourceText);
    setError(null);
    setRunning(false);
    setProgress(null);
    setFinalSeconds(item.totalSeconds);
    // Rebuild a single-block breakdown from the stored pair.
    setDone([
      {
        source: item.sourceText,
        translated: item.translatedText,
        seconds: item.totalSeconds,
      },
    ]);
    // Keep the stored joined text exact even if it was multi-sentence:
    // `done` above renders via join, which matches how it was stored.
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handleDelete(id: number) {
    await api.deleteHistoryItem({ id });
    void queryClient.invalidateQueries({ queryKey: ["plamo-history"] });
  }

  async function handleClearHistory() {
    await api.clearHistory({});
    setConfirmClear(false);
    void queryClient.invalidateQueries({ queryKey: ["plamo-history"] });
  }

  const direction = input.trim() ? detect(input) : null;
  const online = status.data?.online;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        {/* Status strip */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-4 text-xs text-[var(--dim)]">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className="inline-block h-2 w-2 rounded-full"
              style={{
                backgroundColor:
                  status.isPending ? "var(--dim)" : online ? "var(--moss)" : "var(--accent)",
              }}
            />
            {status.isPending
              ? "サーバー確認中…"
              : online
                ? "翻訳サーバー稼働中"
                : "翻訳サーバー停止中"}
          </span>
          <span>{status.data?.modelLabel ?? "PLaMo 3 Translate 0.8B · GGUF Q4_K_M"}</span>
          <button
            type="button"
            aria-label="サーバー状態を再確認"
            className="underline underline-offset-2"
            onClick={() => void status.refetch()}
          >
            再確認
          </button>
        </div>
        {status.data && !status.data.online ? (
          <p className="mt-2 text-sm" style={{ color: "var(--accent)" }}>
            {status.data.detail}
            。VM側の常駐サービス（systemd: plamo-translate）が自動復旧します。少し待って再確認してください。
          </p>
        ) : null}

        {/* Input */}
        <section className="mt-5">
          <div className="flex items-end justify-between gap-3">
            <label
              htmlFor="source-text"
              className="font-display text-lg font-semibold"
            >
              原文
            </label>
            <div className="flex items-center gap-2">
              {direction ? (
                <span
                  className="rounded-full px-2.5 py-1 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--surface-alt)",
                    color: direction.targetLang === "en" ? "var(--accent)" : "var(--moss)",
                  }}
                >
                  {langLabel(direction.sourceLang)} → {langLabel(direction.targetLang)}
                </span>
              ) : null}
              {input ? (
                <button
                  type="button"
                  aria-label="原文をクリア"
                  className="rounded-full px-2.5 py-1 text-xs text-[var(--dim)] underline underline-offset-2"
                  onClick={() => setInput("")}
                >
                  クリア
                </button>
              ) : null}
            </div>
          </div>
          <textarea
            id="source-text"
            aria-label="翻訳する文章"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="ここに文章を貼るか入力すると、自動で翻訳します。日本語は英語へ、それ以外は日本語へ。"
            rows={6}
            className="mt-2 w-full resize-y rounded-[var(--radius)] border bg-[var(--surface)] p-4 text-base leading-7 outline-none focus:ring-2 focus:ring-[var(--accent)]"
            style={{ borderColor: "var(--border)" }}
          />
          <p className="mt-1 text-right text-xs text-[var(--dim)]">
            {input.length} 文字
            {input.trim() ? ` · ${splitSentences(input).length} 文` : ""}
          </p>
        </section>

        {/* Output */}
        <section className="mt-4">
          <div className="flex items-end justify-between gap-3">
            <h2 className="font-display text-lg font-semibold">訳文</h2>
            <div className="flex items-center gap-3 text-xs text-[var(--dim)]">
              {running && progress ? (
                <span>
                  翻訳中… {progress.current} / {progress.total} 文 · {liveSeconds.toFixed(1)} 秒
                </span>
              ) : finalSeconds !== null && translatedText ? (
                <span>{finalSeconds.toFixed(2)} 秒</span>
              ) : null}
              <button
                type="button"
                aria-label="訳文をコピー"
                disabled={!translatedText}
                className="rounded-full px-3 py-1.5 text-sm font-medium disabled:opacity-40"
                style={{
                  backgroundColor: copied ? "var(--moss)" : "var(--accent)",
                  color: "var(--accent-ink)",
                }}
                onClick={() => void handleCopy()}
              >
                {copied ? "コピーしました" : "コピー"}
              </button>
            </div>
          </div>
          <div
            aria-live="polite"
            className="mt-2 min-h-32 rounded-[var(--radius)] border bg-[var(--surface)] p-4"
            style={{ borderColor: "var(--border)" }}
          >
            {error ? (
              <p className="text-sm" style={{ color: "var(--accent)" }}>
                {error}
              </p>
            ) : translatedText ? (
              <p className="font-display text-lg leading-9 whitespace-pre-wrap">
                {translatedText}
                {running ? <span className="animate-pulse"> ▍</span> : null}
              </p>
            ) : (
              <p className="text-sm text-[var(--dim)]">
                {running
                  ? "翻訳中…"
                  : "原文を入力すると、ここに訳文が文ごとに順に表示されます。"}
              </p>
            )}
          </div>

          {done.length > 1 && !running ? (
            <div className="mt-2">
              <button
                type="button"
                aria-expanded={showBreakdown}
                className="text-xs text-[var(--dim)] underline underline-offset-2"
                onClick={() => setShowBreakdown((v) => !v)}
              >
                {showBreakdown ? "文ごとの内訳を閉じる" : `文ごとの内訳（${done.length}文）を見る`}
              </button>
              {showBreakdown ? (
                <ol className="mt-2 space-y-2">
                  {done.map((d, i) => (
                    <li
                      key={i}
                      className="rounded-[var(--radius)] border bg-[var(--surface)] p-3 text-sm"
                      style={{ borderColor: "var(--border)" }}
                    >
                      <p className="text-[var(--dim)]">{d.source}</p>
                      <p className="mt-1">{d.translated}</p>
                      <p className="mt-1 text-xs text-[var(--dim)]">{d.seconds.toFixed(2)} 秒</p>
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* History */}
        <section className="mt-10">
          <div className="flex items-end justify-between gap-3">
            <h2 className="font-display text-lg font-semibold">履歴</h2>
            {history.data && history.data.items.length > 0 ? (
              confirmClear ? (
                <span className="flex items-center gap-2 text-xs">
                  <span className="text-[var(--dim)]">全部消しますか？</span>
                  <button
                    type="button"
                    aria-label="履歴をすべて削除する"
                    className="font-medium underline underline-offset-2"
                    style={{ color: "var(--accent)" }}
                    onClick={() => void handleClearHistory()}
                  >
                    削除する
                  </button>
                  <button
                    type="button"
                    aria-label="履歴の全削除をやめる"
                    className="text-[var(--dim)] underline underline-offset-2"
                    onClick={() => setConfirmClear(false)}
                  >
                    やめる
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label="履歴をすべて削除"
                  className="text-xs text-[var(--dim)] underline underline-offset-2"
                  onClick={() => setConfirmClear(true)}
                >
                  すべて削除
                </button>
              )
            ) : null}
          </div>

          {history.isPending ? (
            <p className="mt-3 text-sm text-[var(--dim)]">読み込み中…</p>
          ) : history.data && history.data.items.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {history.data.items.map((item) => (
                <li
                  key={item.id}
                  className="rounded-[var(--radius)] border bg-[var(--surface)] p-3"
                  style={{ borderColor: "var(--border)" }}
                >
                  <button
                    type="button"
                    aria-label={`履歴を開く: ${item.sourceText.slice(0, 40)}`}
                    className="block w-full text-left"
                    onClick={() => loadHistoryItem(item)}
                  >
                    <p className="line-clamp-2 text-sm text-[var(--dim)]">{item.sourceText}</p>
                    <p className="mt-1 line-clamp-2 text-sm">{item.translatedText}</p>
                    <p className="mt-1 text-xs text-[var(--dim)]">
                      {langLabel(item.sourceLang)} → {langLabel(item.targetLang)} ·{" "}
                      {item.totalSeconds.toFixed(2)} 秒 · {item.sentenceCount} 文 ·{" "}
                      {new Date(item.createdAt).toLocaleString("ja-JP")}
                    </p>
                  </button>
                  <div className="mt-1 text-right">
                    <button
                      type="button"
                      aria-label="この履歴を削除"
                      className="px-2 py-1 text-xs text-[var(--dim)] underline underline-offset-2"
                      onClick={() => void handleDelete(item.id)}
                    >
                      削除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-[var(--dim)]">
              まだ履歴はありません。翻訳するとここに残ります。
            </p>
          )}
        </section>

        {/* About / license */}
        <section className="mt-10 border-t pt-5" style={{ borderColor: "var(--border)" }}>
          <h2 className="font-display text-base font-semibold">この翻訳について</h2>
          <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
            Preferred Networks の PLaMo 3 Translate 0.8B（GGUF Q4_K_M）を、このVM上の
            llama.cpp llama-server で動かしています。文章は外部に出ず、このVMの中で翻訳されます。
            長い文章は文ごとに分けて順に訳すので、タイムアウトしにくくなっています。
            チャットで「PLaMo翻訳で訳して」と頼んでも、画面を開かずに同じモデルで翻訳できます。
          </p>
          <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
            {status.data?.licenseSummary ??
              "PLaMo Community License: 個人・非商用（学術含む）は無償・事前登録不要。商用は直近事業年度の売上10億円以下なら事前登録で無償、それを超える場合は PFN との別途契約が必要です。"}
          </p>
          <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <a
              href="https://www.preferred.jp/ja/blog/tech/plamo-3-translate-weight-release"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              PFN 公式ブログ（技術解説）
            </a>
            <a
              href="https://huggingface.co/collections/pfnet/plamo-3-translate"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              Hugging Face コレクション
            </a>
          </p>
        </section>
      </main>
    </div>
  );
}
