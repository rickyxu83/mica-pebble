#!/usr/bin/env python3
"""
Mica v0.4.0 LAN WAV Forensic Receiver (zero external dependencies).
Usage:
  python3 scripts/forensic_receiver.py --port 8787 --out ./forensic_wavs
Configure `http://<YOUR_PC_LAN_IP>:8787/mica-wav` in Mica Clay Settings.
Supports both automatic PKJS POST uploads and on-demand Clay WebView uploads (CORS enabled).
"""
import argparse
import base64
import datetime
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer


def make_handler(out_dir):
    class Handler(BaseHTTPRequestHandler):
        def _send_cors(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Mica-Meta")

        def do_OPTIONS(self):
            self.send_response(204)
            self._send_cors()
            self.end_headers()

        def do_GET(self):
            files = []
            if os.path.isdir(out_dir):
                files = sorted(f for f in os.listdir(out_dir) if f.endswith(".wav"))
            payload = json.dumps({
                "ok": True,
                "service": "mica-forensic",
                "savedWavCount": len(files),
                "files": files[-20:]
            }).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self._send_cors()
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length) if length > 0 else b""
            meta_raw = self.headers.get("X-Mica-Meta", "")
            meta = {}
            if meta_raw:
                try:
                    meta = json.loads(base64.b64decode(meta_raw).decode("utf-8"))
                except Exception as exc:
                    meta = {"meta_decode_error": str(exc)}

            os.makedirs(out_dir, exist_ok=True)
            ts = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
            rnd = meta.get("round", 0)
            stem = f"r{int(rnd):03d}_{ts}"
            wav_path = os.path.join(out_dir, stem + ".wav")
            meta_path = os.path.join(out_dir, stem + ".json")

            with open(wav_path, "wb") as f:
                f.write(body)
            with open(meta_path, "w", encoding="utf-8") as f:
                json.dump(meta, f, ensure_ascii=False, indent=2)

            print(
                f"[SAVED] {wav_path} ({len(body)}B) "
                f"codec={meta.get('codec')} wavMs={meta.get('wavMs')} "
                f"ratio={meta.get('ratio')} miss={len(meta.get('missingSeqs', []))} "
                f"rms={meta.get('rmsDb')}dB peak={meta.get('peak')} "
                f"clip={meta.get('clippedSamples')} snr={meta.get('snrDb')}dB "
                f"sp={meta.get('speechPct')}%",
                flush=True,
            )
            resp = json.dumps({"ok": True, "file": os.path.basename(wav_path), "bytes": len(body)}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self._send_cors()
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, fmt, *args):
            pass

    return Handler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--out", default="./forensic_wavs")
    args = ap.parse_args()
    srv = HTTPServer((args.host, args.port), make_handler(args.out))
    print(f"Mica forensic WAV receiver listening on http://{args.host}:{args.port}/mica-wav -> {args.out}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
