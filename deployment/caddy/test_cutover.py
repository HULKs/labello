"""Probe the candidate Caddyfile with a disposable backend and document root."""

import gzip
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class CutoverRouting(unittest.TestCase):
    def test_candidate_routes(self):
        release_stream = threading.Event()

        class Backend(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_GET(self):
                if self.path == "/events":
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    self.wfile.write(b'data: {"type":"resync"}\n\n')
                    self.wfile.flush()
                    release_stream.wait(timeout=10)
                    return
                self.send_response(404)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"path": self.path}).encode())

        api = ThreadingHTTPServer(("127.0.0.1", 0), Backend)
        self.addCleanup(api.server_close)
        threading.Thread(target=api.serve_forever, daemon=True).start()
        self.addCleanup(api.shutdown)
        scratch = Path("target/scratch")
        scratch.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as directory:
            root = Path(directory).resolve()
            chunk = root / "_app/immutable/entry/start.abcdef.js"
            chunk.parent.mkdir(parents=True)
            chunk.write_bytes(b"fixture chunk")
            entry = root / "index.html"
            entry.write_bytes(b"fixture entry")
            style = root / "_app/immutable/assets/app.abcdef.css"
            style.parent.mkdir()
            style.write_bytes(b"body { margin: 0 }")
            for asset in (entry, chunk, style):
                Path(f"{asset}.gz").write_bytes(gzip.compress(asset.read_bytes(), mtime=0))
            with socket.socket() as reservation:
                reservation.bind(("127.0.0.1", 0))
                port = reservation.getsockname()[1]
            config = (Path(__file__).parent / "live/Caddyfile").read_text()
            config = config.replace("/var/lib/labello/releases/current/browser", str(root))
            config = config.replace("127.0.0.1:8080", f"127.0.0.1:{api.server_port}")
            file = root / "Caddyfile"
            file.write_text("{\n admin off\n}\n" + config)
            env = dict(os.environ, LABELLO_SITE_ADDRESS=f"http://127.0.0.1:{port}",
                       XDG_CONFIG_HOME=directory, XDG_DATA_HOME=directory)
            with subprocess.Popen([os.environ.get("CADDY", "caddy"), "run", "--config", file],
                                  env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as proxy:
                try:
                    for _ in range(100):
                        self.assertIsNone(proxy.poll())
                        try:
                            with socket.create_connection(("127.0.0.1", port), timeout=1):
                                break
                        except ConnectionRefusedError:
                            time.sleep(0.05)
                    for path, code, body in [
                        ("/datasets/fixture.a/annotate", 200, b"fixture entry"),
                        ("/_app/immutable/entry/start.abcdef.js", 200, b"fixture chunk"),
                        ("/_app/immutable/missing.js", 404, None),
                        ("/api/missing", 404, b'{"path": "/missing"}'),
                        ("/api", 404, b'{"path": "/"}'),
                    ]:
                        with self.subTest(path=path):
                            client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                            try:
                                client.request("GET", path, headers={"Accept": "text/html"})
                                response = client.getresponse()
                                self.assertEqual(response.status, code)
                                if path.startswith("/_app/immutable/"):
                                    cache = response.getheader("Cache-Control", "")
                                    if code == 200:
                                        self.assertIn("immutable", cache)
                                    else:
                                        self.assertNotIn("immutable", cache)
                                        self.assertNotIn("max-age=31536000", cache)
                                if body is not None:
                                    self.assertEqual(response.read(), body)
                            finally:
                                client.close()
                    for path, asset, policy in [
                        ("/datasets/fixture.a/inspect", entry, "no-cache"),
                        ("/_app/immutable/entry/start.abcdef.js", chunk, "immutable"),
                        ("/_app/immutable/assets/app.abcdef.css", style, "immutable"),
                    ]:
                        with self.subTest(compressed=path):
                            client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                            try:
                                client.request("GET", path, headers={
                                    "Accept": "text/html", "Accept-Encoding": "gzip"
                                })
                                response = client.getresponse()
                                self.assertEqual(response.status, 200)
                                self.assertEqual(response.getheader("Content-Encoding"), "gzip")
                                self.assertIn(policy, response.getheader("Cache-Control", ""))
                                self.assertEqual(response.read(), Path(f"{asset}.gz").read_bytes())
                            finally:
                                client.close()
                    for headers, status in [({"Range": "bytes=900-"}, 416),
                                            ({"If-Match": '"different"'}, 412)]:
                        client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                        try:
                            client.request("GET", "/_app/immutable/entry/start.abcdef.js", headers=headers)
                            response = client.getresponse()
                            self.assertEqual(response.status, status)
                            self.assertNotIn("immutable", response.getheader("Cache-Control", ""))
                        finally:
                            client.close()
                    client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                    try:
                        client.request("GET", "/api/events", headers={"Accept-Encoding": "gzip"})
                        stream = client.getresponse()
                        self.assertIsNone(stream.getheader("Content-Encoding"))
                        self.assertEqual(stream.readline(), b'data: {"type":"resync"}\n')
                    finally:
                        client.close()
                finally:
                    release_stream.set()
                    proxy.terminate()


if __name__ == "__main__":
    unittest.main()
