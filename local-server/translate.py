#!/usr/bin/env python3
"""Translate Japanese/English using a local PLaMo 3 Translate llama-server.

Use --target ja/en to override the simple character-based language heuristic.
The CLI needs only Python's standard library and a running llama-server.
"""
import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8080/v1/chat/completions"
MODEL = "plamo-3-translate"
JP_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff]")
SENT_RE = re.compile(r"(?<=[。！？])\s*|(?<=[.!?])\s+(?=[A-Z0-9\"'（(])")


def detect_target(text):
    return "en" if JP_RE.search(text) else "ja"


def split_sentences(text):
    parts = [p.strip() for p in SENT_RE.split(text.strip()) if p.strip()]
    return parts or ([text.strip()] if text.strip() else [])


def translate_one(sentence, target):
    body = json.dumps({
        "model": MODEL,
        "messages": [{"role": "user", "content": sentence}],
        "chat_template_kwargs": {"target_lang": target},
        "temperature": 0,
        "max_tokens": 512,
        "stop": ["<|plamo:tag|>", "<|plamo:bos|>"],
    }).encode("utf-8")
    req = urllib.request.Request(
        BASE, data=body, headers={"Content-Type": "application/json"}
    )
    t0 = time.monotonic()
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    text = data["choices"][0]["message"]["content"]
    if not isinstance(text, str) or not text.strip():
        raise ValueError("llama-server returned an empty translation")
    return text.strip(), time.monotonic() - t0


def translate_text(text, target=None):
    if not isinstance(text, str) or not text.strip():
        raise ValueError("翻訳する文章を入力してください。")
    target = target or detect_target(text)
    if target not in ("en", "ja"):
        raise ValueError("target must be ja or en")
    started = time.monotonic()
    per_sentence = []
    for s in split_sentences(text):
        tr, dt = translate_one(s, target)
        per_sentence.append({"sentence": s, "translated": tr, "seconds": round(dt, 2)})
    return {
        "target_lang": target,
        "translated_text": (" " if target == "en" else "").join(
            p["translated"] for p in per_sentence
        ),
        "total_seconds": round(time.monotonic() - started, 2),
        "per_sentence": per_sentence,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("text", nargs="*", help="text to translate (or stdin)")
    parser.add_argument("--target", choices=("en", "ja"))
    args = parser.parse_args(argv)
    text = " ".join(args.text) if args.text else sys.stdin.read()
    try:
        result = translate_text(text, args.target)
    except (ValueError, KeyError, IndexError, TypeError, OSError) as exc:
        print(f"翻訳に失敗しました: {exc}", file=sys.stderr)
        return 2
    print(result["translated_text"])
    # Only timing metadata to stderr; do not duplicate source text in log output.
    print(json.dumps({
        "target_lang": result["target_lang"],
        "total_seconds": result["total_seconds"],
        "sentence_seconds": [p["seconds"] for p in result["per_sentence"]],
    }, ensure_ascii=False), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
