# Heat & Water

An installable, single-owner dashboard for BRUNATA-METRONA Köln’s BRUdirekt portal. Runs on a VPS with React, TypeScript, Fastify and SQLite.

- Checks BRUdirekt every six hours while the owner is signed out. On failure it backs off, records the issue, and pauses for owner review when BRUNATA rejects sign-in or requests a security challenge.
- Captures the monthly values, projections, weather-adjusted heating figures, and building benchmarks the account makes available. Compressed source charts retain revisions and portal detail. The dashboard and export retain the source units. BRUNATA publishes monthly and some accounts provide hot-water energy in kWh only.
- Generates weekly recaps and monthly reports in Europe/Berlin. A monthly report waits for the provider to publish the preceding month, up to the 21st. Estimates are excluded from usage averages, reports, and anomaly detection. Heating alerts use comparable months from previous years. Water alerts require at least three preceding readings.
- Uses passkeys with device verification, strict HTTPS session cookies, and private authenticated API responses. Web Push messages contain a generic title and open the private Reports view. On iPhone and iPad, install the app from Safari before enabling push.

## E.ON electricity

Settings can connect to Mein E.ON using its email-code sign-in. The dashboard keeps the resulting browser session in the private state directory and checks saved meter readings daily. It imports the reading date, cumulative kWh and reason, and keeps previous imports if a check fails. Renew sign-in in Settings if the provider expires the session. Use the E.ON link to submit readings on the provider's site.

Settings can save your E.ON email and password after a successful sign-in. The browser encrypts the credentials with AES-GCM using a key derived from a dashboard passkey with WebAuthn PRF support. The VPS stores the ciphertext so you can choose **Use saved E.ON login** from another browser or device where the same passkey is available and supports PRF. Enter the E.ON email code if prompted. You can uncheck saving to sign in manually, or use **Forget saved login** to remove the saved copy.

To enable this connection on the VPS, provision Chromium and Xvfb with `xvfb-run` and `xauth`. Place a Chromium distribution compatible with Playwright under `/opt/heat-water-meter/eon-chromium`, install `deploy/eon-browser` at `/opt/heat-water-meter/eon-browser` with mode `0755`, and install `deploy/heat-water-meter-eon.conf` as `/etc/systemd/system/heat-water-meter.service.d/eon.conf`. Reload systemd before the release restart. Protect the session file like credentials and keep it outside exports and database backups.

## Development

Run `npm ci`, `npm run check` and `npm run build` with Node 24. Run `npm start` and open `http://localhost:8082`. `METER_DATA_DIR` configures the private state directory, and the optional `METER_BRUNATA_FILE` accepts a private JSON file containing `username` and `password`.

Run `node server/admin.ts setup-code` with the same state directory to issue the single-use enrollment code. It expires in 48 hours. To run the passkey browser smoke test, install Chromium with `npx playwright-core install chromium`, then run `npm run test:browser`. A local Chromium executable can be selected with `CHROMIUM_PATH`.

## VPS deployment

1. Install the Node 24 binary at `/opt/heat-water-meter/node` and install Node and npm on the operator’s `PATH`. Create the `heat-water-meter` system user and group, `/opt/heat-water-meter/releases`, and the root-only `/etc/heat-water-meter` directory.
2. Install `deploy/app.env.example` as `/etc/heat-water-meter/app.env` with mode `0600`. Set the permanent HTTPS origin. Encrypt the private BRUNATA JSON on the VPS using `systemd-creds encrypt --with-key=host --name=brunata.json - /etc/heat-water-meter/brunata.cred`, providing JSON via stdin. Restrict it to root. The application receives it as a systemd credential.
3. Install the service and timers in `deploy/` under `/etc/systemd/system`. Validate and apply the reverse-proxy configuration from `deploy/Caddyfile.example`, replacing the hostname as needed. For Cloudflare, use Full (strict) TLS and let the app’s shell, API, and service worker load without a browser challenge.
4. Run `sudo systemctl daemon-reload`, then `deploy/release.sh` from a clean commit. The script runs the checks, builds the committed source, switches the release symlink, and verifies readiness. It retains the previous release for rollback. Enable `heat-water-meter.service`, `heat-water-meter-health.timer`, and `heat-water-meter-backup.timer` with `systemctl enable --now`.
5. Run the command below via an authenticated VPS shell. Enter the output on the app’s enrollment screen and create the owner passkey. After sign-in, you can add a backup passkey and enable push in Settings.

```sh
sudo -u heat-water-meter env METER_DATA_DIR=/var/lib/heat-water-meter \
  /opt/heat-water-meter/node /opt/heat-water-meter/current/server/admin.ts setup-code
```

The health timer records readiness, worker heartbeat, available space and public HTTPS failures in the systemd journal. Use `journalctl -u heat-water-meter -u heat-water-meter-health -u heat-water-meter-backup` to investigate. After addressing a paused account connection, run the enrollment command with `resume` in place of `setup-code`. The worker starts the next check within a minute.

Database backups go to `/var/lib/heat-water-meter/backup-*.sqlite` and rotate after seven copies. They contain private data and authentication state. Keep an encrypted copy off the VPS if you need recovery from VPS loss. The app keeps archived values available when the source is offline.

BRUNATA publishes its resident data cadence and account options in its [official BRUdirekt help](https://www.brunata-metrona.de/bewohner/verbrauch-und-abrechnung/unterjaehrige-verbrauchsinformation-uvi/nutzerhilfe-zur-uvi/).

## Estimated costs

The private dashboard estimates euros for consumption, meter intervals, daily pace, and building comparisons. “How costs are estimated” lists the active assumptions and reference sources. Cumulative meter totals need an earlier reading of the same meter to establish a cost. Hot-water volume includes the water, sewerage and estimated energy to heat it. Adding the separate heating-energy estimate would count that energy twice.

Household-specific rates live in `prices.json` in the private meter data directory. The dashboard reads it on each refresh. Keep it readable only by the service account and replace it atomically. All rates are gross euros. The optional `electricity` array takes a `from` date (inclusive), optional `until` date (exclusive), `perKwh`, `annualBase`, and a short `source` label. The optional `water` object accepts `perM3` for combined drinking water and wastewater and a `source`. The optional `heat` object accepts `perKwh` and a `source`. Uncovered periods use the reference rates shown in the app.
