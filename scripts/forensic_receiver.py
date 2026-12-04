#!/usr/bin/env python3
"""
Mica v0.4.0 LAN WAV Forensic Receiver (zero external dependencies).
Usage:
  python3 scripts/forensic_receiver.py --port 8787 --out ./forensic_wavs
Configure `http://<YOUR_PC_LAN_IP>:8787/mica-wav` in Mica Clay Settings.
"""
import argparse
import base64
import datetime
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer


def make_handler(out_dir):
    class Handler(BaseHTTPRequestHandler):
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
                f"rms={meta.get('rmsDb')}dB peak={meta.get('peak')} clip={meta.get('clippedSamples')}"
            )
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(b'{"ok":true}')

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
    print(f"Mica forensic WAV receiver listening on http://{args.host}:{args.port}/mica-wav -> {args.out}")
    srv.serve_forever()


if __name__ == "__main__":
    main()
