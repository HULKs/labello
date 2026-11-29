"""Opt-in negative type check for the OAuth callback. Run from the repository root."""
import json
from pathlib import Path
import subprocess
import tempfile


def main():
    build = subprocess.run(
        ["cargo", "check", "--locked", "-p", "labello-client", "--message-format=json"],
        stdout=subprocess.PIPE, text=True, check=True,
    )
    externs = {}
    for line in build.stdout.splitlines():
        artifact = json.loads(line)
        name = artifact.get("target", {}).get("name")
        if artifact["reason"] == "compiler-artifact" and name in ("labello_client", "labello_domain"):
            externs[name] = next(Path(p) for p in artifact["filenames"] if p.endswith(".rmeta"))

    with tempfile.TemporaryDirectory() as out:
        def compile_call(expression):
            source = f"""
                use labello_client::{{AuthApi, HttpLabelloApi}};
                fn fixture<T>() -> T {{ unimplemented!() }}
                pub async fn probe(api: &HttpLabelloApi) -> Result<(), labello_client::ClientError> {{
                    {expression}
                    Ok(())
                }}
            """
            args = ["rustc", "--edition=2024", "--crate-type=lib", "--emit=metadata",
                    "--error-format=json", "--out-dir", out, "-L",
                    f"dependency={externs['labello_domain'].parent}"]
            for name, path in externs.items():
                args.extend(["--extern", f"{name}={path}"])
            return subprocess.run([*args, "-"], input=source, capture_output=True, text=True)

        control = compile_call("let _: String = api.github_login_url("
                               "labello_client::OAuthLoginRequest { return_to: None }).await?;")
        assert control.returncode == 0, control.stderr
        print("GitHub login navigation control compiled", flush=True)
        # Infer the argument so deleting the retired request DTO cannot mask the diagnostic.
        callback = compile_call("let _account: labello_domain::UserAccount = "
                                "api.github_callback(fixture()).await?;")
        assert callback.returncode != 0, "D14: account-returning github_callback call compiled"
        diagnostics = [json.loads(line) for line in callback.stderr.splitlines()]
        errors = [d for d in diagnostics if d.get("code") and d["level"] == "error"]
        assert len(errors) == 1, callback.stderr
        error = errors[0]
        code = error["code"]["code"]
        if code == "E0599":
            assert "no method named `github_callback`" in error["message"], callback.stderr
        else:
            assert code == "E0308" and any(
                "expected `UserAccount`" in (span.get("label") or "")
                for span in error["spans"]
            ), callback.stderr


if __name__ == "__main__":
    main()
