## Intro

![demo](demo.png)

This Docker container is a IDE / Code editor, built from [C9 SDK](https://github.com/c9/core) ([fork](https://github.com/lequanghuylc/c9sdk) with sub path + new Node.js support). With C9 IDE you can set up development environments in the cloud. It comes with [nvm](https://nvm.sh/), [pm2](https://pm2.keymetrics.io/) and [nginx](https://www.nginx.com/) that can help you publish your application pulically accessible to the world.

[![Deploy on Railway](https://railway.app/button.svg)](https://railway.app/template/EjubUu?referralCode=kmHOLH)

## Routing

nginx listens on port `8080`:

- `/ide/` → the Cloud9 IDE (basic auth `c9sdk:$C9SDK_PASSWORD`, or [Google sign-in](#google-sign-in-firebase) with `C9_AUTH=firebase`)
- `/` → the main application on `127.0.0.1:3000`. While nothing listens there (no `GIT_REPO` deployed yet), a static welcome page ([nginx/welcome](nginx/welcome/index.html)) is shown with a link to the IDE and how to deploy.

So one domain is enough: `https://domain.com/` for the app and `https://domain.com/ide/` for the IDE.

Nothing to change in deployed projects: [ensure-ide-route.sh](pm2-server-managers/ensure-ide-route.sh) adds
`include /etc/nginx/snippets/c9-ide.conf;` to every `server {}` block in `/etc/nginx/sites-enabled` — at start,
right after `setup-nginx.sh` and every 10s (in case a project regenerates its conf). So with `DOMAIN_NAME` set,
`https://$DOMAIN_NAME/ide/` works automatically. If a conf can't take the route (e.g. it defines its own `/ide`
location, `nginx -t` fails), it is left unchanged.

## Variable

- `C9SDK_PASSWORD`: password for basic auth. it would be publically accessible if this env is not defined
- `GIT_REPO`: automatic git repo deployment
- `GIT_BRANCH`: target branch, if not present, default branch will be used.
- `DOMAIN_NAME`: domain of the deployed project (used by its `setup-nginx.sh`). The IDE is available at `$DOMAIN_NAME/ide/` too.
- `INITIAL_COMMAND`: custom command that can be used for installing custom dependencies or even start your git repo your own way
- `C9_SUB_PATH`: sub path of the IDE, default `/ide`. If you change it, change `nginx/c9-ide.conf` (and `nginx/c9-ide.firebase.conf`) too. Set it to an empty string to serve the IDE at the root again.
- `C9_AUTH`: `basic` (default) or `firebase` (Google sign-in, see below).

## Google sign-in (Firebase)

Basic auth is a single shared password that can be brute forced. With `C9_AUTH=firebase` the IDE is
protected by Google sign-in instead, limited to a list of admin emails:

- `/ide/...` without a session shows a "Sign in with Google" page. After signing in with an email from
  `C9_ADMIN_EMAILS`, [c9-auth](auth/server.js) sets a signed, HttpOnly session cookie and nginx lets every IDE
  request through (`auth_request`, websockets included).
- The IDE then listens on `127.0.0.1:3399` only and has no basic auth: publishing port 3399 no longer gives
  access to it, everything goes through nginx and the sign-in.
- The Firebase ID token is verified with Google's public keys (signature, project, expiry, verified email), so no
  service account or secret from Firebase is needed. Removing an email from `C9_ADMIN_EMAILS` (and restarting
  the container) revokes its access immediately, even with a valid cookie.
- Sign out: `https://<domain>/ide/logout`.

### How the login works

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant N as nginx (8080 / project port)
    participant A as c9-auth (127.0.0.1:3398)
    participant G as Google / Firebase
    participant I as IDE (127.0.0.1:3399)

    B->>N: GET /ide/
    N->>A: auth_request: is the c9_session cookie valid?
    A-->>N: 401 (no / invalid / expired cookie)
    N-->>B: 401 + "Sign in with Google" page (/ide/login)
    B->>G: Firebase JS SDK: Google popup, user picks an account
    G-->>B: Firebase ID token (JWT signed by Google, valid 1h)
    B->>N: POST /ide/__auth/session {idToken}
    N->>A: forward
    A->>A: verify signature with Google public keys, project, expiry, email_verified
    A->>A: email in C9_ADMIN_EMAILS? (else 403 "not allowed")
    A-->>B: Set-Cookie c9_session (HMAC signed, HttpOnly, Path=/ide, C9_AUTH_SESSION_DAYS)
    B->>N: GET /ide/ (with cookie), then assets, XHR, websocket
    N->>A: auth_request (every request)
    A-->>N: 204 (cookie valid and email still an admin)
    N->>I: proxy to the IDE
    I-->>B: IDE
```

1. Every request under `/ide/` goes through nginx, which asks c9-auth (`auth_request`) whether the
   `c9_session` cookie is valid. Without it nginx answers with the sign-in page (status 401), so no IDE page,
   asset or websocket is reachable before signing in.
2. The sign-in page uses the Firebase JS SDK to open the Google popup. Firebase returns an **ID token**: a JWT
   signed by Google that says "this is user@gmail.com, verified".
3. The page sends the ID token to c9-auth once. c9-auth checks it with Google's public keys (no Firebase secret
   needed), then checks the email against `C9_ADMIN_EMAILS`. Other Google accounts get "not allowed".
4. c9-auth answers with its own session cookie (`email + expiry`, signed with the session secret). The Firebase
   token is not kept. From then on only that cookie is checked, on every request, together with
   `C9_ADMIN_EMAILS` (removing an email locks it out at the next request after a restart).
5. After `C9_AUTH_SESSION_DAYS` the cookie expires and the sign-in page is shown again.
   `/ide/logout` deletes the cookie in the browser.

### Ports: why the IDE port 3399 is closed

|                     | basic (default)                              | `C9_AUTH=firebase`                                |
| ------------------- | -------------------------------------------- | ------------------------------------------------- |
| IDE listens on      | `0.0.0.0:3399`, with basic auth              | `127.0.0.1:3399`, **no password**                 |
| Who checks the user | the IDE itself (password)                    | nginx + c9-auth (Google sign-in)                  |
| `domain → 3399`     | works (asks for the password)                | **502**: nothing listens for outside connections  |
| `domain → nginx` `/ide/` | works (asks for the password)           | works (Google sign-in)                            |

In firebase mode the IDE itself has no password: the Google check happens in nginx. If port 3399 were reachable
from outside, a domain pointing to it would skip nginx and open the IDE without signing in. So the IDE only
listens inside the container, and every domain must point to the nginx port (`8080`, or the port of the
deployed project's nginx conf) and open `/ide/`.

On Railway (or any proxy / ngrok): a public domain whose target port is `3399` returns **502** in firebase mode.
Change its target port to the nginx port and use `https://<that-domain>/ide/`. Also add that domain to the
Firebase **Authorized domains** (see below).

Variables:

- `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`: web app config of the Firebase project.
- `FIREBASE_AUTH_DOMAIN`: default `<FIREBASE_PROJECT_ID>.firebaseapp.com`.
- `C9_ADMIN_EMAILS`: Google accounts allowed to use the IDE, comma separated.
- `C9_AUTH_SESSION_DAYS`: session length, default `7`.
- `C9_AUTH_SESSION_SECRET`: optional, key that signs the session cookies. By default a random key is created
  in `/root/.c9/auth-session-secret` (sessions survive restarts while that file is kept).

Firebase console, once per project:

1. Authentication → Sign-in method → enable **Google**.
2. Authentication → Settings → **Authorized domains**: add every domain the IDE is opened on
   (`localhost` is there by default). Otherwise the sign-in popup fails with `auth/unauthorized-domain`.
3. Project settings → Your apps → add a **Web app** and copy `apiKey` / `projectId` into the env.

If `C9_AUTH=firebase` is set but the Firebase variables or `C9_ADMIN_EMAILS` are missing, nobody can sign in
(the IDE stays locked rather than falling back to no authentication).

## Build args

- `NODE_VERSION` (default `24`): Node.js version of the IDE server, its file/terminal worker and the default `node` in the container.
- `C9SDK_REPO` / `C9SDK_BRANCH`: which c9sdk repository / branch to build.

Python: Python 3 from Ubuntu (`python` = `python3`, with `pip` and `venv`). Python 2.7 is no longer installed.

## What is the best use case for this?

- Online - cross device development. it is an alternative to [code-server](https://github.com/coder/code-server). it is lighter than code-server which will be more resouce (cost) effective.
- Run any real world application without Docker (DinD is not yet supported in Railway)
- Gitlab Runner Shell executor for Gitlab CI/CD 

## Instructions to run real world application

- Run your application at some local port. for example: __python -m SimpleHTTPServer 9000__ to start a static web server at port 9000.
- Prepare your domain and add to __Service settings -> networking__. make sure the DNS record is setup.
- Add a nginx conf files to __/etc/nginx/sites-enabled__ to reserve proxy your application. make sure to use __server_name your_domain;__
- Run __nginx -t__ to test your .conf file
- Run __nginx -s reload__ to apply changes.
- Your application should be pulically accessible now.

### Auto Git Repo Deployment
- The start script checks the environment variable `GIT_REPO` (and `GIT_BRANCH`) and automatically clones and deploys the repository.
- `GIT_REPO` should be `https` url containing access token key
- The repo will be cloned to `/root/the-project`.
- The repo needs to have the following deployment structure, which is: 
    - `depoyments`: folder
    - - `deploy.sh`: suppose to install project deps and start the project
    - - `setup-cron.sh` suppose to setup cron for automatically checking new commit and pull and re-deploy
    - - `setup-nginx.sh` suppose to setup nginx reserve proxy with production domain name

