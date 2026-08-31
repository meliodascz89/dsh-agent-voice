#!/usr/bin/env python3
"""Local TTS worker for dsh-agent-voice.

A small stdlib-only HTTP server for fast, low-memory agent announcements.
Piper is the default engine (distinct, offline, internet-curated voices);
XTTS v2 is available as a multilingual fallback.

Endpoints:
  GET  /health   -> {"ok": true}
  POST /tts      {text, voice, language}  -> {"ok": true, "audio": path}
  POST /voices   {}                       -> {"ok": true, "voices": [...]}

Piper voice models live in ~/.local/share/piper/<model>.onnx(.json).
"""
import json
import os
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# XTTS v2 model is licensed under Coqui's non-commercial CPML. Using this
# plugin constitutes agreement; set COQUI_TOS_AGREED=1 explicitly if preferred.
os.environ.setdefault("COQUI_TOS_AGREED", "1")

HOST = "127.0.0.1"
PORT = 7863
BASE = os.path.dirname(os.path.abspath(__file__))
LOG_PATH = os.path.join(BASE, "agent_voice_worker.log")
OUT_DIR = os.environ.get("VOICE_OUTPUT_DIR") or "/Volumes/KvaDisk/Projekty/HarnessPlugs/dabing"
PIPER_DIR = os.path.join(os.path.expanduser("~"), ".local", "share", "piper")

# Curated voices (downloaded from https://huggingface.co/rhasspy/piper-voices).
PIPER_VOICES = {
    "jirka": ("cs_CZ-jirka-medium", "cs"),
    "kasandra": ("cs_CZ-kasandra-medium", "cs"),
    "lessac": ("en_US-lessac-medium", "en"),
    "ryan": ("en_US-ryan-high", "en"),
}


def log(msg):
    line = "[%s] %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    try:
        with open(LOG_PATH, "a") as fh:
            fh.write(line)
    except Exception:
        pass
    try:
        print(line, end="")
    except Exception:
        pass


_xtts = None


def get_xtts():
    global _xtts
    if _xtts is None:
        import torch
        _orig_load = torch.load

        def _load(*a, **kw):
            kw.setdefault("weights_only", False)
            return _orig_load(*a, **kw)

        torch.load = _load
        from TTS.api import TTS
        log("loading XTTS v2 ...")
        _xtts = TTS("tts_models/multilingual/multi-dataset/xtts_v2")
        log("XTTS v2 ready")
    return _xtts


def _piper_paths(model_name):
    onnx = os.path.join(PIPER_DIR, model_name + ".onnx")
    config = os.path.join(PIPER_DIR, model_name + ".onnx.json")
    if not (os.path.isfile(onnx) and os.path.isfile(config)):
        return None, None
    return onnx, config


def tts_piper(text, model_name, output):
    from piper import PiperVoice
    onnx, config = _piper_paths(model_name)
    if not (onnx and config):
        raise RuntimeError(
            "piper voice %s nenalezen v %s — stáhni jej z rhasspy/piper-voices" % (model_name, PIPER_DIR)
        )
    voice = PiperVoice.load(onnx, config)
    with wave.open(output, "wb") as w:
        voice.synthesize_wav(text, w)
    return output


def tts_xtts(text, language, output):
    tts = get_xtts()
    tts.tts_to_file(text=text, file_path=output, language=language)
    return output


def synthesize(text, voice, language, output):
    if voice == "xtts":
        return tts_xtts(text, language or "cs", output)
    model_name, default_lang = PIPER_VOICES.get(voice, ("cs_CZ-jirka-medium", "cs"))
    return tts_piper(text, model_name, output)


def list_voices():
    voices = []
    for name, (model_name, lang) in PIPER_VOICES.items():
        onnx, _ = _piper_paths(model_name)
        voices.append({"id": name, "name": model_name, "language": lang, "available": bool(onnx)})
    try:
        get_xtts  # noqa: B018
        voices.append({"id": "xtts", "name": "XTTS v2 (multilingual)", "language": "cs,en", "available": True})
    except Exception:
        voices.append({"id": "xtts", "name": "XTTS v2 (multilingual)", "language": "cs,en", "available": False})
    return voices


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, obj, status=200):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        if length <= 0:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == "/health":
            return self._send_json({"ok": True})
        return self._send_json({"ok": False, "error": "not found"}, 404)

    def do_POST(self):
        try:
            body = self._read_json()
            if self.path == "/tts":
                return self._tts(body)
            if self.path == "/voices":
                return self._send_json({"ok": True, "voices": list_voices()})
            return self._send_json({"ok": False, "error": "not found"}, 404)
        except Exception as exc:
            log("error: %s" % exc)
            return self._send_json({"ok": False, "error": str(exc)}, 500)

    def _tts(self, body):
        text = (body.get("text") or "").strip()
        if not text:
            return self._send_json({"ok": False, "error": "missing text"}, 400)
        voice = body.get("voice") or "jirka"
        language = body.get("language") or "cs"
        os.makedirs(OUT_DIR, exist_ok=True)
        output = body.get("output") or os.path.join(OUT_DIR, "agent-voice-%d.wav" % int(time.time() * 1000))
        synthesize(text, voice, language, output)
        return self._send_json({"ok": True, "audio": output})


if __name__ == "__main__":
    os.makedirs(OUT_DIR, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    log("agent-voice worker listening on http://%s:%d" % (HOST, PORT))
    server.serve_forever()
