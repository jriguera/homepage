import { createHash } from "node:crypto";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";

import cache from "memory-cache";

import { DEFAULT_ACTIONS, VALID_ACTIONS, normalizeUnit, parseActions } from "./utils";

import getServiceWidget from "utils/config/service-helpers";
import createLogger from "utils/logger";
import { formatApiCall } from "utils/proxy/api-helpers";
import { httpProxy, httpRequest, httpsRequest } from "utils/proxy/http";
import widgets from "widgets/widgets";

const proxyName = "cockpitSystemdProxyHandler";
const logger = createLogger(proxyName);

// Cockpit drops a session about 15 seconds after login when no WebSocket is attached, however often
// its channels are used. Renew it a little earlier; a 404 still triggers a new login.
const SESSION_TTL_MS = 12 * 1000;

const STATUS_SCRIPT =
  'systemctl show --no-pager --timestamp=unix -p Id,Description,LoadState,ActiveState,SubState,ActiveEnterTimestamp,MainPID "$0"';
const ACTION_SCRIPT = 'systemctl --no-ask-password --no-block "$0" "$1"; echo "exit-status=$?"';

// Channel URLs carry the CSRF token in their path. httpProxy logs the path when a request fails,
// so channel requests use the raw request helpers with the same TLS behaviour (self-signed
// certificates accepted) and log only a sanitised message.
//
// No keep-alive: Cockpit closes the connection after a channel response without announcing it, so a
// pooled socket may be reused while it is being closed and fail with "socket hang up".
const httpsAgent = new HttpsAgent({ keepAlive: false, rejectUnauthorized: false });
const httpAgent = new HttpAgent({ keepAlive: false });

// Logins in progress by session key. Cockpit refuses more than 10 simultaneous logins, so widgets
// that poll at the same time must share one.
const pendingLogins = new Map();

class CockpitError extends Error {
  constructor(message, { transient = false } = {}) {
    super(message);
    this.status = 502;
    this.transient = transient; // network failure: safe to retry for read-only requests
  }
}

// One session per Cockpit URL + user + password: widgets sharing a login share the session, while a
// widget with a different (e.g. wrong) password never reuses another widget's session. The password
// only enters the key as a hash.
function sessionKey(widget) {
  const passwordHash = createHash("sha256").update(String(widget.password)).digest("hex").slice(0, 16);
  return `${proxyName}__session.${widget.url}.${widget.username}.${passwordHash}`;
}

function apiUrl(widget, endpoint) {
  return formatApiCall(widgets[widget.type].api, { ...widget, endpoint });
}

function agentFor(url) {
  return new URL(url).protocol === "https:" ? httpsAgent : httpAgent;
}

function cookieFromHeaders(responseHeaders) {
  const setCookie = responseHeaders?.["set-cookie"];
  const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const cookie of cookies) {
    const pair = typeof cookie === "string" ? cookie.split(";")[0].trim() : "";
    if (pair.startsWith("cockpit=") && pair.length > "cockpit=".length) return pair;
  }
  return null;
}

function bodyText(data) {
  if (Buffer.isBuffer(data)) return data.toString();
  if (typeof data === "string") return data;
  return "";
}

async function login(widget) {
  const authorization = Buffer.from(`${widget.username}:${widget.password}`).toString("base64");
  const url = apiUrl(widget, "login");
  const [status, , data, responseHeaders] = await httpProxy(url, {
    method: "GET",
    agent: agentFor(url),
    headers: {
      Authorization: `Basic ${authorization}`,
      Accept: "application/json",
      // httpProxy adds cookies from its shared jar unless a Cookie header is set. Cockpit prefers a
      // valid session cookie over Basic auth, so a jar cookie from another widget's login would make
      // this login reuse that session. A cookie Cockpit ignores keeps the jar out.
      Cookie: "homepage-cockpit-login=1",
    },
  });

  if (status !== 200) {
    let problem = `HTTP ${status}`;
    const transient = Boolean(data?.error?.message);
    if (transient) {
      problem = data.error.message; // httpProxy's network error object
    } else {
      try {
        problem = JSON.parse(bodyText(data)).problem ?? problem;
      } catch {
        // not JSON, keep the status
      }
    }
    logger.error("Cockpit login failed for user '%s': %s", widget.username, problem);
    throw new CockpitError(`Cockpit login failed: ${problem}`, { transient });
  }

  let token;
  try {
    token = JSON.parse(bodyText(data))["csrf-token"];
  } catch {
    token = undefined;
  }
  const cookie = cookieFromHeaders(responseHeaders);
  if (!token || !cookie) {
    logger.error("Cockpit login for user '%s' returned no session cookie or CSRF token", widget.username);
    throw new CockpitError("Cockpit login failed: no session returned");
  }

  const session = { cookie, token };
  cache.put(sessionKey(widget), session, SESSION_TTL_MS);
  return session;
}

async function spawn(widget, session, script, args) {
  const open = { payload: "stream", spawn: ["/bin/sh", "-c", script, ...args], err: "out" };
  const query = Buffer.from(JSON.stringify(open)).toString("base64");
  const url = new URL(apiUrl(widget, `channel/${session.token}?${query}`));
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;

  try {
    const [status, , data] = await request(url, {
      method: "GET",
      agent: agentFor(url),
      headers: { Cookie: session.cookie },
    });
    return [status, bodyText(data)];
  } catch (error) {
    const rawError = Array.isArray(error) ? error[1] : error;
    logger.error("Error calling Cockpit at %s//%s: %s", url.protocol, url.host, rawError?.message ?? "unknown error");
    throw new CockpitError(`Cockpit unreachable: ${rawError?.message ?? "unknown error"}`, { transient: true });
  }
}

// Return the cached session, or log in once for all the requests waiting for it.
function getSession(widget) {
  const key = sessionKey(widget);
  const session = cache.get(key);
  if (session) return session;

  if (!pendingLogins.has(key)) {
    pendingLogins.set(
      key,
      login(widget).finally(() => pendingLogins.delete(key)),
    );
  }
  return pendingLogins.get(key);
}

// Run a script in the user's Cockpit session, with one retry: after a 404 (session gone, the script
// did not run) with a new session, or after a network failure when `retryNetworkErrors` is set. The
// latter is only for read-only scripts, because an action may have run before the connection failed.
async function runInSession(widget, script, args, { retryNetworkErrors = false } = {}) {
  const key = sessionKey(widget);

  for (let attempt = 0; ; attempt += 1) {
    const canRetry = attempt === 0;
    try {
      const session = await getSession(widget);
      const [status, output] = await spawn(widget, session, script, args);
      if (status === 200) return output;
      if (status !== 404) throw new CockpitError(`Cockpit channel error: HTTP ${status}`);

      // Another request may have renewed the session already: only drop the one that failed.
      if (cache.get(key) === session) cache.del(key);
      if (!canRetry) throw new CockpitError("Cockpit rejected the session");
      logger.debug("Cockpit session expired, logging in again");
    } catch (error) {
      if (!(canRetry && retryNetworkErrors && error.transient)) throw error;
      logger.debug("Retrying after a network failure: %s", error.message);
    }
  }
}

export function parseShowOutput(output) {
  const values = {};
  output.split("\n").forEach((line) => {
    const separator = line.indexOf("=");
    if (separator > 0) values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  });
  return values;
}

// "@1735000000" (--timestamp=unix) → ISO string; empty, "n/a" or "0" → null
export function parseTimestamp(raw) {
  if (!raw) return null;
  const match = /^@(\d+)$/.exec(raw);
  if (!match) return null;
  const seconds = Number(match[1]);
  return seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
}

// Split the "exit-status=N" line printed by ACTION_SCRIPT from the command's output.
export function parseActionOutput(output) {
  const lines = output.replace(/\s+$/, "").split("\n");
  const match = /^exit-status=(\d+)$/.exec(lines.at(-1)?.trim() ?? "");
  if (!match) return { exitStatus: null, message: output.trim() };
  return { exitStatus: Number(match[1]), message: lines.slice(0, -1).join("\n").trim() };
}

export default async function cockpitSystemdProxyHandler(req, res) {
  const { group, service, endpoint, index } = req.query;

  if (!group || !service) {
    logger.debug("Invalid or missing service '%s' or group '%s'", service, group);
    return res.status(400).json({ error: "Invalid proxy service type" });
  }

  const widget = await getServiceWidget(group, service, index);
  if (!widget) {
    logger.debug("Invalid or missing widget for service '%s' in group '%s'", service, group);
    return res.status(400).json({ error: "Invalid proxy service type" });
  }

  if (!widget.url || !widget.username || !widget.password) {
    logger.error("cockpit-systemd requires url, username and password");
    return res.status(400).json({ error: "cockpit-systemd requires url, username and password" });
  }

  // The unit only ever comes from the stored widget config, never from the request.
  const unit = normalizeUnit(widget.unit);
  if (!unit) {
    logger.error("Missing or invalid unit '%s'", widget.unit);
    return res.status(400).json({ error: "Missing or invalid unit in widget configuration" });
  }

  const action = endpoint || "status";

  try {
    if (action === "status") {
      const output = await runInSession(widget, STATUS_SCRIPT, [unit], { retryNetworkErrors: true });
      const values = parseShowOutput(output);
      if (!values.LoadState) {
        logger.error("Unexpected systemctl output for unit %s: %s", unit, output.trim());
        return res.status(500).json({ error: output.trim() || "Unexpected systemctl output" });
      }
      return res.status(200).json({
        unit: values.Id || unit,
        loadState: values.LoadState,
        activeState: values.ActiveState,
        subState: values.SubState,
        since: values.ActiveState === "active" ? parseTimestamp(values.ActiveEnterTimestamp) : null,
        description: values.Description ?? "",
        mainPid: Number(values.MainPID) || 0,
      });
    }

    const allowedActions = parseActions(widget.actions, DEFAULT_ACTIONS);
    if (!VALID_ACTIONS.includes(action) || !allowedActions.includes(action)) {
      logger.debug("Action '%s' is not allowed for unit %s", action, unit);
      return res.status(403).json({ error: "Action not allowed" });
    }
    if (req.method !== "POST") {
      return res.status(403).json({ error: "Actions require POST" });
    }

    const output = await runInSession(widget, ACTION_SCRIPT, [action, unit]);
    const { exitStatus, message } = parseActionOutput(output);
    if (exitStatus === 0) {
      logger.info("systemctl %s %s queued", action, unit);
      return res.status(200).json({ ok: true, action, unit });
    }

    const error = message || (exitStatus === null ? "Unexpected output from systemctl" : `exit status ${exitStatus}`);
    logger.error("systemctl %s %s failed: %s", action, unit, error);
    const status = /access denied/i.test(error) ? 403 : 500;
    return res.status(status).json({ ok: false, action, unit, error });
  } catch (error) {
    if (error instanceof CockpitError) {
      return res.status(error.status).json({ error: error.message });
    }
    logger.error("Unexpected error for unit %s: %s", unit, error?.message ?? error);
    return res.status(500).json({ error: "Unexpected error" });
  }
}
