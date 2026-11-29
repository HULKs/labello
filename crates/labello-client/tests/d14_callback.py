"""Run the opt-in D14 behavioral witness from the repository root."""
from functools import partial
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import subprocess
import tempfile
from threading import Thread
from urllib.parse import urlsplit


ACCOUNT = {"userId": "d14", "displayName": "D14",
           "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"}


class Stub(BaseHTTPRequestHandler):
    def __init__(self, *args, trace, **kwargs):
        self.trace = trace
        super().__init__(*args, **kwargs)

    def log_message(self, *args):
        pass

    def respond(self):
        path = urlsplit(self.path).path
        with self.trace.open("a") as log:
            print(self.command, path, file=log)
        bodies = {
            "/auth/github/callback": ACCOUNT,
            "/auth/options": {"githubOauth": True, "localAdminLogin": True},
            "/me": {"account": ACCOUNT, "canCreateDatasets": True, "csrfToken": "fixture"},
            "/logout": None,
        }
        bodies["/auth/local-admin"] = bodies["/me"]
        self.send_response(200 if path in bodies else 404)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(bodies.get(path)).encode())

    # BaseHTTPRequestHandler dispatches each HTTP method to do_<method>.
    def __getattr__(self, name):
        if name.startswith("do_"):
            return self.respond
        raise AttributeError(name)


def main():
    tests = Path(__file__).resolve().parent
    # Cargo discovers tests/<name>/main.rs. Only the explicit run creates it.
    with tempfile.TemporaryDirectory(dir=tests, prefix="d14_run_") as tmp:
        target = Path(tmp)
        trace = target / "requests"
        trace.touch()
        trait_file = tests.parent / "src/traits/administration.rs"
        driver = (tests / "d14/driver.rs").read_text()
        (target / "main.rs").write_text(driver + "\nauth_trait! {\n" + trait_file.read_text() + "\n}")
        with HTTPServer(("127.0.0.1", 0), partial(Stub, trace=trace)) as server:
            thread = Thread(target=server.serve_forever)
            thread.start()
            try:
                subprocess.run(
                    ["cargo", "test", "--locked", "-p", "labello-client", "--test",
                     target.name, "--", "--nocapture"],
                    env={**os.environ, "D14_BASE": f"http://127.0.0.1:{server.server_port}",
                         "D14_TRACE": str(trace)}, check=True,
                )
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    main()
