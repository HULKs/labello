"""Opt-in OAuth navigation witness. Run from the repository root."""
from pathlib import Path
import re
import subprocess
import tempfile


def main():
    # Inspect compiled functions so trait method spelling and Rust type aliases
    # do not determine which HTTP implementation the witness examines.
    with tempfile.TemporaryDirectory() as out:
        mir = Path(out) / "client.mir"
        subprocess.run(
            ["cargo", "rustc", "--locked", "-p", "labello-client", "--lib",
             "--", f"--emit=mir={mir}"],
            check=True,
        )
        functions = re.findall(r"^fn .*?^}", mir.read_text(), re.MULTILINE | re.DOTALL)

    def route_functions(route):
        return [body for body in functions if route in body]

    # Fail closed if the compiler changes how it prints route literals or
    # navigation calls. Login is the existing URL-only operation.
    login = route_functions("/auth/github/login")
    assert any("HttpLabelloApi::endpoint(" in body for body in login), "missing login URL control"
    for body in route_functions("/auth/github/callback"):
        # A URL builder is allowed. All transport operations on this redirect
        # belong to browser navigation, including a JSON request for UserAccount.
        assert ("HttpLabelloApi::endpoint(" in body
                and "HttpLabelloApi::request(" not in body
                and "::send(" not in body
                and "::json" not in body), (
            "D14: OAuth callback used outside navigation in " + body.splitlines()[0]
        )


if __name__ == "__main__":
    main()
