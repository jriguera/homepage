# cockpit-systemd Widget

Shows the status of **one systemd unit** and offers **Start / Stop / Restart**
buttons. Homepage's server logs in to the host's
[Cockpit](https://cockpit-project.org/) with Basic auth and runs `systemctl` in
that user's Cockpit session. No extra service and no browser login are needed.
What the user may do is decided by polkit on the host.

```
src/widgets/cockpit-systemd/
├── component.jsx    # status blocks + action buttons
├── proxy.js         # Cockpit login, session cache, systemctl via Cockpit
├── utils.js         # unit / action parsing shared by proxy and component
└── widget.js        # proxy handler + endpoint mappings
```

## Configuration

One widget per service card. It can sit next to the app's own widget:

```yaml
- Sonarr:
    widgets:
      - type: sonarr
        url: http://127.0.0.1:8989
        key: "{{HOMEPAGE_VAR_SONARR_APIKEY}}"
      - type: cockpit-systemd
        url: https://127.0.0.1:9090
        username: svcadmin
        password: "{{HOMEPAGE_VAR_SVCADMIN_PASSWORD}}"
        unit: p2p-podman-sonarr.service
        actions: [start, stop, restart] # optional
        confirm: [stop, restart] # optional
        refreshInterval: 10000 # optional, ms
```

Docker / Podman labels:

```
homepage.widgets[0].type=cockpit-systemd
homepage.widgets[0].url=https://127.0.0.1:9090
homepage.widgets[0].username=svcadmin
homepage.widgets[0].password={{HOMEPAGE_VAR_SVCADMIN_PASSWORD}}
homepage.widgets[0].unit=p2p-podman-sonarr.service
homepage.widgets[0].actions=[restart]
```

| Field             | Required | Default                  | Meaning                                                                        |
| ----------------- | -------- | ------------------------ | ------------------------------------------------------------------------------ |
| `url`             | yes      |                          | Cockpit base URL. HTTPS with Cockpit's self-signed certificate is accepted.    |
| `username`        | yes      |                          | Linux user Cockpit logs in as. Never root or a wheel user.                     |
| `password`        | yes      |                          | Its password, through `{{HOMEPAGE_VAR_…}}` / `{{HOMEPAGE_FILE_…}}`.            |
| `unit`            | yes      |                          | One unit; `.service` is appended when there is no suffix.                      |
| `actions`         | no       | `[start, stop, restart]` | Buttons to show. `[]` = status only. Labels accept `[a, b]`, `["a"]` or `a,b`. |
| `confirm`         | no       | `[stop, restart]`        | Actions that ask for confirmation first.                                       |
| `refreshInterval` | no       | `10000`                  | Status poll interval in ms.                                                    |
| `fields`          | no       | all                      | Standard filter over the `status`, `substate` and `since` blocks.              |

Only `unit`, `actions`, `confirm` and `refreshInterval` are sent to the browser;
`url`, `username` and `password` stay on the server.

## Widget fields

- **Status**: `ActiveState`, coloured green (active), red (failed), grey
  (inactive) or amber (activating, deactivating, reloading). "Unit not found"
  when systemd does not know the unit.
- **Substate**: `SubState` (`running`, `dead`, `exited`…).
- **Since**: time since the unit became active; `-` when it is not active.

Buttons: Start is disabled while the unit is active, Stop while it is inactive
or failed, all while a request is in flight. After an action the status is
refreshed immediately and again after 2 s (`--no-block` queues the job). A
failed action shows its message under the buttons until the next successful
one.

## How it talks to Cockpit

1. `GET {url}/cockpit/login` with `Authorization: Basic …` returns the
   `cockpit=` session cookie and a `csrf-token`. The session is shared per URL + user + password for 12 seconds:
   Cockpit drops it about 15 seconds after login when no WebSocket is attached.
   Widgets polling at the same time share one login, because Cockpit refuses
   more than 10 at once.
2. Commands run through Cockpit's external channel:
   `GET {url}/cockpit/channel/<csrf-token>?<base64 open command>` with
   `{"payload":"stream","spawn":["/bin/sh","-c",<script>,<args…>],"err":"out"}`.
   The unit and verb are passed as arguments (`$0`, `$1`), never interpolated
   into the script.
3. Status: `systemctl show --timestamp=unix -p Id,Description,LoadState,ActiveState,SubState,ActiveEnterTimestamp,MainPID <unit>`
   (needs systemd ≥ 248 for `--timestamp=unix`).
4. Actions: `systemctl --no-ask-password --no-block <verb> <unit>; echo exit-status=$?`.
   The channel always answers 200, so the exit status is printed and parsed.
5. A 404 from the channel means the session expired: log in again and retry
   once. A status request is also retried once after a network failure; an
   action never is, since it may already have run.

Implementation notes:

- Connections are not kept alive. Cockpit closes them after a channel response
  without announcing it, and reusing one at that moment fails with "socket hang
  up".
- The login request carries a dummy `Cookie` header. httpProxy otherwise adds
  cookies from its shared jar, and Cockpit prefers a valid session cookie over
  Basic auth, so a wrong password could silently reuse another widget's
  session.
- Channel requests bypass httpProxy's logging (they use the raw request
  helpers with the same TLS settings) because the CSRF token is part of the
  URL path. The password, cookie and token are never logged.

## API responses

| Request                 | Response                                                                      |
| ----------------------- | ----------------------------------------------------------------------------- |
| `status`                | 200 `{ unit, loadState, activeState, subState, since, description, mainPid }` |
| action OK (POST)        | 200 `{ ok: true, action, unit }`                                              |
| action denied (POST)    | 403 `{ ok: false, action, unit, error }` (output contains "Access denied")    |
| action failed (POST)    | 500 `{ ok: false, action, unit, error }`                                      |
| action via GET          | 403 (Homepage's proxy only accepts POST for action mappings)                  |
| action not in `actions` | 403                                                                           |
| login failed / down     | 502 `{ error }`                                                               |
| bad config              | 400 `{ error }` (missing url/username/password, invalid unit)                 |

## Security

- The proxy acts only on the unit in the stored config, never on a unit from
  the request, and only with the verbs `start`, `stop`, `restart` (further
  limited by `actions`).
- Cockpit's `spawn` runs **any** command as the configured user, so that user
  must be a dedicated, unprivileged account whose rights come only from a
  polkit rule such as:

  ```js
  polkit.addRule(function (action, subject) {
    if (action.id == "org.freedesktop.systemd1.manage-units" && subject.user == "svcadmin") {
      var unit = action.lookup("unit"),
        verb = action.lookup("verb");
      if (["p2p-podman-sonarr.service"].indexOf(unit) >= 0 && ["start", "stop", "restart"].indexOf(verb) >= 0)
        return polkit.Result.YES;
    }
  });
  ```

- Anyone who can open Homepage can press the buttons and call the proxy
  endpoint directly. Homepage 2.11+ can require a login (`HOMEPAGE_AUTH_ENABLED=true`, see the Homepage auth docs);
  without it, rely on network access control.

## Testing locally

`patches/cockpit-systemd/test/Containerfile` builds a throwaway Fedora container
with systemd, Cockpit (http on port 9090, user `svcadmin` / `testpw`) and a
polkit rule that allows `demo.service` and denies everything else.
