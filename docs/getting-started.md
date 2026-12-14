# Getting started

In development, the API and the web client run as two processes. The web client
forwards `/api` to the server, so the browser uses one address.

## Start the application

Install Rustup and the Node.js version in `apps/labello-web/.nvmrc`. From the repository
root, start the API:

```sh
cargo run --locked -p labello-server
```

It creates `labello.server.toml` if it is missing, uses `datasets/` for data and listens
on `127.0.0.1:8080`. In a second terminal:

```sh
cd apps/labello-web
npm ci
npm run dev
```

Open <http://127.0.0.1:8081> and choose the local administrator sign-in. It signs in as
the first bootstrap administrator, `admin` by default. Keep this login disabled on an
internet-facing installation.

To develop screens without a server, use the client's
[scenarios](../apps/labello-web/README.md#scenarios).

## Create the first dataset

1. Choose **New dataset**. Only bootstrap administrators can create datasets.
2. Choose **Empty**, copy a schema, or [import](import.md) existing labels when the
   server offers it.
3. In Admin > Schema, add classes and box or pose workflows. Choose whether work needs
   approval.
4. In Admin > Images, upload a folder or scan configured relative folders. Identical
   images are recognized by content.
5. In Admin > People, assign annotator, reviewer and data-admin roles. Save changes.
6. Open Annotate, select a workflow and choose **Start labeling**.

See [administration](administration.md) for schema-copy boundaries and dataset
settings, and [annotation and review](annotation.md) for workspace controls.

## Connect and sign in

The web client always calls `/api` on its own address. In production, Caddy forwards it
to the API. Set `LABELLO_API_ORIGIN` to point the development client at another server.

The sign-in page shows the methods the server offers. GitHub OAuth needs the settings
and callback described in [configuration](configuration.md#github-oauth). With the
default [enrollment policy](configuration.md#first-github-login), a new account receives
annotator access to existing datasets. Data admins can change it. Dataset creation also
requires inclusion in `bootstrapAdmins`.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No login method | Confirm the server enables local development login or GitHub OAuth; then try again |
| The client cannot reach the API | Confirm both processes are running and `browserOrigins` contains the exact browser origin |
| OAuth returns without a session | Keep `localhost` and `127.0.0.1` consistent; verify the public callback path and proxy prefix |
| No assignment | Check the selected workflow, role, enabled workflows, active leases and imported coverage. See [assignment](assignment.md#completion-balance) |
| Image load fails | Choose Retry. Check that the source image is still on the server |
| A request fails | Record the displayed request ID and consult redacted server logs |

About is available before and after sign-in and copies the client and server build
details. For production installation and backups, continue with
[deployment](deployment.md) and [operations](operations.md).
