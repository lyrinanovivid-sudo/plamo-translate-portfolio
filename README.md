# PLaMo 翻訳 / Local Japanese-English Translator

日英翻訳をローカルの小型言語モデルで実行するアプリです。技術資料や文章を読む際の翻訳支援を想定し、言語判定、文単位の推論、処理時間の可視化、訳文コピーを組み合わせています。

**担当**：要件整理・設計・実装・動作確認を主担当として実施。生成AIはコード作成・エラー調査の支援に使用しました。

## 画面解説動画（約75秒）

[操作の流れ・検証範囲を見る（MP4）](docs/translation-demo.mp4)

保存済みの実行画面と説明を組み合わせた動画です。連続操作の録画や新規の実モデル動作証明ではありません。

## 動作画面

| 日本語 → 英語 | 英語 → 日本語 |
| --- | --- |
| ![日英翻訳](docs/screenshots/ja-to-en.png) | ![英日翻訳](docs/screenshots/en-to-ja.png) |

2026年12月21日のローカル動作確認時の実際の翻訳結果です。確認用に用意した文章で、時間は当該実行時の参考値です。下記の新しい簡易デモとは画面・履歴仕様が異なります。

## 機能と設計

- 日本語文字の有無で翻訳方向を判定（簡易ヒューリスティック。明示指定も可能）。
- 長文を句読点などで分割し、1文ずつモデルを呼ぶことで進捗や処理時間を確認。
- 量子化した PLaMo 3 Translate 0.8B を llama.cpp のローカル HTTP API から利用。
- 原版（Muse 環境）では翻訳履歴、コピー、文ごとの処理結果を表示。
- 公開準備で追加した簡易ブラウザ版では、Muse SDKなしで翻訳結果・所要時間を確認可能。履歴は永続保存しない。

```mermaid
flowchart TD
    A["原文入力"] --> B["言語判定・文分割"]
    B --> C["ローカルHTTP API"]
    C --> D["PLaMo 3 Translate / llama.cpp"]
    D --> E["訳文・時間を表示"]
```

## 起動方法（確認用ブラウザ版 / CLI）

必要な環境：Python 3.10 以上、llama.cpp の llama-server、GGUF モデル。Python 側は標準ライブラリのみです。GitHub にモデル重み・実データは含めていません。

### 1. モデルを取得

[公式モデルカード](https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF) の手順・条件に従って、`plamo-3-translate-0.8b-Q4_K_M.gguf` を取得してください。

### 2. llama-server を起動

llama-server が PATH にある場合、モデルファイルのある場所で実行します。利用環境に応じてコンテキスト長・スレッド数を調整してください。

```sh
llama-server -m plamo-3-translate-0.8b-Q4_K_M.gguf -c 4096 --host 127.0.0.1 --port 8080 --alias plamo-3-translate --jinja --no-prefill-assistant -t 3
```

ブラウザで `http://127.0.0.1:8080/health` を開き、稼働を確認します。

### 3. ブラウザ版（Muse不要）

別のターミナルでこのリポジトリのルートに移動し、起動します。Windowsで `python3` がない場合は `python` または `py` を使用してください。

```sh
python3 demo/server.py
```

ブラウザで **http://127.0.0.1:8765** を開いて原文を入力し、「翻訳する」を押します。デモはローカル専用で、認証付きの公開Webサービスではありません。原文と訳文をサーバー側に保存しません。llama-server 側のログ設定は各自ご確認ください。

### 4. CLIで確認する場合

```sh
python3 local-server/translate.py "おはようございます。今日は天気が良いです。"
python3 local-server/translate.py "The survey data is checked before the report is created." --target ja
```

標準出力に訳文、標準エラー出力に方向と処理時間を返します。方向を指定しない場合は自動判定します。

## ディレクトリ構成

| パス | 内容 |
| --- | --- |
| `space/client/src/` | React / TypeScript の原版UI |
| `space/server/src/` | Muse SDK のサーバーアクション・ローカル推論呼び出し |
| `space/drizzle/` | 原版の翻訳履歴スキーマとマイグレーション |
| `local-server/translate.py` | Python CLI、文分割、推論リクエスト |
| `demo/` | 公開準備で追加した独立動作確認用ブラウザ版 |
| `tests/` | Python CLI・HTTPデモの自動テスト |
| `docs/screenshots/` | 過去の実モデル動作確認画面 |

**原版の制約**：`space/` は Muse ランタイムと `@hatch/space-sdk` を前提にします。標準の Bun 環境だけでは原版をビルドできません。一般環境では独立デモまたはCLIをご使用ください。元のVM固有の常駐化・監視スクリプトは公開用パッケージから除外しています。

## 検証

```sh
python3 -m unittest discover -s tests -v
```

2026年12月21日：**19件合格**。言語判定・文分割・結果結合・明示方向指定・HTTPリクエスト形式・空入力・接続失敗・確認用デモのHTTPルートを確認しました。モデル応答はモックを用いており、翻訳精度の合格を意味しません。

過去に日英・英日の実モデル動作を確認済み（上記スクリーンショット）。今回追加したデモを実モデルで再検証すること、長文のトークン上限、他言語混在、翻訳精度の定量評価、同時利用負荷は今後の課題です。

## モデル・利用条件

Built with PLaMo — モデルは株式会社Preferred Networks提供の [PLaMo 3 Translate](https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF) です。モデル重みは本リポジトリに同梱していません。利用時は公式の [PLaMo Community License（日本語）](https://plamo.preferredai.jp/info/plamo-community-license-ja) を確認してください。モデルのライセンスと本リポジトリのソースの利用条件は別です。ソースの再配布等を許可するオープンソースライセンスは現時点では未指定です。
