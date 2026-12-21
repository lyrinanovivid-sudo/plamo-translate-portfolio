import contextlib
import importlib.util
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "local-server"))
import translate


class TranslationTests(unittest.TestCase):
    def test_japanese_direction(self):
        self.assertEqual(translate.detect_target("こんにちは"), "en")

    def test_english_direction(self):
        self.assertEqual(translate.detect_target("Hello."), "ja")

    def test_japanese_split(self):
        self.assertEqual(translate.split_sentences("こんにちは。元気？"), ["こんにちは。", "元気？"])

    def test_english_split(self):
        self.assertEqual(translate.split_sentences("Hello. How are you?"), ["Hello.", "How are you?"])

    def test_blank_split(self):
        self.assertEqual(translate.split_sentences("  "), [])

    @patch.object(translate, "translate_one", side_effect=[("Hello.", .2), ("Goodbye.", .3)])
    def test_sequential_join_english(self, call):
        result = translate.translate_text("こんにちは。さようなら。")
        self.assertEqual(result["translated_text"], "Hello. Goodbye.")
        self.assertEqual([c.args for c in call.call_args_list], [("こんにちは。", "en"), ("さようなら。", "en")])
        self.assertEqual(len(result["per_sentence"]), 2)

    @patch.object(translate, "translate_one", side_effect=[("こんにちは。", .2), ("さようなら。", .3)])
    def test_join_japanese(self, call):
        self.assertEqual(translate.translate_text("Hello. Goodbye.")["translated_text"], "こんにちは。さようなら。")

    def test_invalid_target(self):
        with self.assertRaises(ValueError):
            translate.translate_text("Hello", "fr")

    def test_blank_input(self):
        with self.assertRaises(ValueError):
            translate.translate_text(" ")

    @patch.object(translate, "translate_one", return_value=("こんにちは。", .2))
    def test_explicit_cli_target_not_added_to_text(self, call):
        with contextlib.redirect_stdout(io.StringIO()) as buf, contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(translate.main(["Hello.", "--target", "ja"]), 0)
        call.assert_called_once_with("Hello.", "ja")
        self.assertEqual(buf.getvalue().strip(), "こんにちは。")

    @patch.object(translate.urllib.request, "urlopen")
    def test_http_request_contract(self, request):
        request.return_value.__enter__.return_value.read.return_value = json.dumps(
            {"choices": [{"message": {"content": " Hello "}}]}
        ).encode()
        self.assertEqual(translate.translate_one("こんにちは", "en")[0], "Hello")
        req = request.call_args.args[0]
        body = json.loads(req.data)
        self.assertEqual(req.full_url, translate.BASE)
        self.assertEqual(body["chat_template_kwargs"], {"target_lang": "en"})
        self.assertEqual(body["messages"], [{"role": "user", "content": "こんにちは"}])
        self.assertEqual(body["temperature"], 0)
        self.assertEqual(request.call_args.kwargs["timeout"], 120)

    @patch.object(translate.urllib.request, "urlopen")
    def test_empty_model_response(self, request):
        request.return_value.__enter__.return_value.read.return_value = b'{"choices":[{"message":{"content":" "}}]}'
        with self.assertRaises(ValueError):
            translate.translate_one("Hello", "ja")

    @patch.object(translate, "translate_one", side_effect=OSError("offline"))
    def test_cli_error_returns_nonzero(self, call):
        with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(translate.main(["Hello."]), 2)


if __name__ == "__main__":
    unittest.main()
