import cache from "memory-cache";
import { beforeEach, describe, expect, it, vi } from "vitest";

import createMockRes from "test-utils/create-mock-res";

const { httpProxy, httpsRequest, httpRequest, getServiceWidget, logger } = vi.hoisted(() => ({
  httpProxy: vi.fn(),
  httpsRequest: vi.fn(),
  httpRequest: vi.fn(),
  getServiceWidget: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("utils/proxy/http", () => ({ httpProxy, httpsRequest, httpRequest }));
vi.mock("utils/config/service-helpers", () => ({ default: getServiceWidget }));
vi.mock("utils/logger", () => ({ default: () => logger }));
vi.mock("widgets/widgets", () => ({
  default: { "cockpit-systemd": { api: "{url}/cockpit/{endpoint}" } },
}));

import cockpitSystemdProxyHandler, { parseActionOutput, parseShowOutput, parseTimestamp } from "./proxy";

const WIDGET = {
  type: "cockpit-systemd",
  url: "https://127.0.0.1:9090",
  username: "svcadmin",
  password: "s3cret-password",
  unit: "p2p-podman-sonarr",
};

const STATUS_OUTPUT = [
  "MainPID=1234",
  "Id=p2p-podman-sonarr.service",
  "Description=Sonarr container",
  "LoadState=loaded",
  "ActiveState=active",
  "SubState=running",
  "ActiveEnterTimestamp=@1766570400",
  "",
].join("\n");

function loginOk(token = "tok-1", cookie = "abc123") {
  return [
    200,
    "application/json",
    Buffer.from(JSON.stringify({ "csrf-token": token, user: "svcadmin" })),
    { "set-cookie": [`cockpit=${cookie}; Path=/; Secure; HttpOnly`] },
  ];
}

function channel(status, body) {
  return [status, "text/plain", Buffer.from(body), {}];
}

// Decode the spawn command sent in the channel URL query
function openCommand(callIndex = 0) {
  const url = httpsRequest.mock.calls[callIndex][0];
  return JSON.parse(Buffer.from(url.search.slice(1), "base64").toString());
}

function makeReq(endpoint, method = "GET", extra = {}) {
  const query = { group: "Media", service: "Sonarr", index: "1", ...extra };
  if (endpoint) query.endpoint = endpoint;
  return { method, query };
}

describe("widgets/cockpit-systemd/proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    httpProxy.mockReset();
    httpsRequest.mockReset();
    cache.clear();
    getServiceWidget.mockResolvedValue({ ...WIDGET });
  });

  it("logs in with Basic auth and returns the unit status", async () => {
    httpProxy.mockResolvedValueOnce(loginOk());
    httpsRequest.mockResolvedValueOnce(channel(200, STATUS_OUTPUT));

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    const [loginUrl, loginParams] = httpProxy.mock.calls[0];
    expect(loginUrl).toBe("https://127.0.0.1:9090/cockpit/login");
    expect(loginParams.headers.Authorization).toBe(
      `Basic ${Buffer.from("svcadmin:s3cret-password").toString("base64")}`,
    );
    // an explicit Cookie keeps httpProxy's shared jar from sending another session's cookie
    expect(loginParams.headers.Cookie).toBe("homepage-cockpit-login=1");

    const [channelUrl, channelParams] = httpsRequest.mock.calls[0];
    expect(channelUrl.pathname).toBe("/cockpit/channel/tok-1");
    expect(channelParams.headers.Cookie).toBe("cockpit=abc123");
    expect(channelParams.agent.options.rejectUnauthorized).toBe(false);
    // pooled sockets race with Cockpit closing them ("socket hang up")
    expect(channelParams.agent.keepAlive).toBe(false);
    expect(loginParams.agent.keepAlive).toBe(false);

    const open = openCommand();
    expect(open.payload).toBe("stream");
    expect(open.err).toBe("out");
    expect(open.spawn.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
    expect(open.spawn[2]).toContain("systemctl show");
    expect(open.spawn.slice(3)).toEqual(["p2p-podman-sonarr.service"]);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      unit: "p2p-podman-sonarr.service",
      loadState: "loaded",
      activeState: "active",
      subState: "running",
      since: new Date(1766570400 * 1000).toISOString(),
      description: "Sonarr container",
      mainPid: 1234,
    });
  });

  it("reuses the cached session for later requests", async () => {
    httpProxy.mockResolvedValueOnce(loginOk());
    httpsRequest.mockResolvedValue(channel(200, STATUS_OUTPUT));

    await cockpitSystemdProxyHandler(makeReq("status"), createMockRes());
    await cockpitSystemdProxyHandler(makeReq("status"), createMockRes());

    expect(httpProxy).toHaveBeenCalledTimes(1);
    expect(httpsRequest).toHaveBeenCalledTimes(2);
  });

  it("does not reuse another widget's session when the password differs", async () => {
    httpProxy
      .mockResolvedValueOnce(loginOk())
      .mockResolvedValueOnce([
        401,
        "application/json",
        Buffer.from(JSON.stringify({ problem: "authentication-failed" })),
        {},
      ]);
    httpsRequest.mockResolvedValue(channel(200, STATUS_OUTPUT));

    await cockpitSystemdProxyHandler(makeReq("status"), createMockRes());

    getServiceWidget.mockResolvedValueOnce({ ...WIDGET, password: "wrong" });
    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(502);
    expect(httpProxy).toHaveBeenCalledTimes(2);
  });

  it("reports a missing unit as loadState not-found without a since value", async () => {
    httpProxy.mockResolvedValueOnce(loginOk());
    httpsRequest.mockResolvedValueOnce(
      channel(
        200,
        "Id=nope.service\nLoadState=not-found\nActiveState=inactive\nSubState=dead\nActiveEnterTimestamp=\n",
      ),
    );

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ loadState: "not-found", activeState: "inactive", since: null }));
  });

  it("returns 502 when the login is rejected", async () => {
    httpProxy.mockResolvedValueOnce([
      401,
      "application/json",
      Buffer.from(JSON.stringify({ problem: "authentication-failed" })),
      {},
    ]);

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(502);
    expect(res.body.error).toContain("authentication-failed");
    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it("returns 502 when Cockpit is unreachable", async () => {
    httpProxy.mockResolvedValue([500, "application/json", { error: { message: "connect ECONNREFUSED" } }, null]);

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(502);
    expect(res.body.error).toContain("ECONNREFUSED");
  });

  it("returns 502 when the login response has no session cookie", async () => {
    httpProxy.mockResolvedValueOnce([200, "application/json", Buffer.from('{"csrf-token":"t"}'), {}]);

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(502);
  });

  it("logs in again and retries once when a cached session gets 404", async () => {
    httpProxy.mockResolvedValueOnce(loginOk("tok-1", "old")).mockResolvedValueOnce(loginOk("tok-2", "new"));
    httpsRequest
      .mockResolvedValueOnce(channel(200, STATUS_OUTPUT)) // first request, fresh session
      .mockResolvedValueOnce(channel(404, "")) // cached session expired
      .mockResolvedValueOnce(channel(200, STATUS_OUTPUT)); // retry with the new session

    await cockpitSystemdProxyHandler(makeReq("status"), createMockRes());
    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(200);
    expect(httpProxy).toHaveBeenCalledTimes(2);
    expect(httpsRequest).toHaveBeenCalledTimes(3);
    expect(httpsRequest.mock.calls[2][0].pathname).toBe("/cockpit/channel/tok-2");
    expect(httpsRequest.mock.calls[2][1].headers.Cookie).toBe("cockpit=new");
  });

  it("does not retry more than once", async () => {
    httpProxy.mockResolvedValueOnce(loginOk("tok-1")).mockResolvedValueOnce(loginOk("tok-2"));
    httpsRequest
      .mockResolvedValueOnce(channel(200, STATUS_OUTPUT))
      .mockResolvedValueOnce(channel(404, ""))
      .mockResolvedValueOnce(channel(404, ""));

    await cockpitSystemdProxyHandler(makeReq("status"), createMockRes());
    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(502);
    expect(httpProxy).toHaveBeenCalledTimes(2);
    expect(httpsRequest).toHaveBeenCalledTimes(3);
  });

  it("shares one login between widgets that poll at the same time", async () => {
    httpProxy.mockResolvedValue(loginOk());
    httpsRequest.mockImplementation(async () => channel(200, STATUS_OUTPUT));

    const responses = Array.from({ length: 12 }, () => createMockRes());
    await Promise.all(responses.map((res) => cockpitSystemdProxyHandler(makeReq("status"), res)));

    expect(responses.every((res) => res.statusCode === 200)).toBe(true);
    expect(httpProxy).toHaveBeenCalledTimes(1);
  });

  it("logs in once when several widgets find the session expired", async () => {
    httpProxy.mockResolvedValueOnce(loginOk("tok-1", "old")).mockResolvedValueOnce(loginOk("tok-2", "new"));
    let expired = false;
    httpsRequest.mockImplementation(async (url) =>
      expired && url.pathname.endsWith("tok-1") ? channel(404, "") : channel(200, STATUS_OUTPUT),
    );
    await cockpitSystemdProxyHandler(makeReq("status"), createMockRes());
    expired = true;

    const responses = Array.from({ length: 4 }, () => createMockRes());
    await Promise.all(responses.map((res) => cockpitSystemdProxyHandler(makeReq("status"), res)));

    expect(responses.every((res) => res.statusCode === 200)).toBe(true);
    expect(httpProxy).toHaveBeenCalledTimes(2);
  });

  it("can log in again after a failed login", async () => {
    httpProxy.mockResolvedValueOnce([401, "application/json", Buffer.from("{}"), {}]).mockResolvedValueOnce(loginOk());
    httpsRequest.mockResolvedValue(channel(200, STATUS_OUTPUT));

    const res1 = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res1);
    expect(res1.statusCode).toBe(502);
    expect(httpProxy).toHaveBeenCalledTimes(1); // a rejected password is not retried

    const res2 = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res2);
    expect(res2.statusCode).toBe(200);
  });

  it("retries a status request once after a network failure", async () => {
    httpProxy.mockResolvedValue(loginOk());
    httpsRequest
      .mockRejectedValueOnce([500, new Error("socket hang up")])
      .mockResolvedValueOnce(channel(200, STATUS_OUTPUT));

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(200);
    expect(httpsRequest).toHaveBeenCalledTimes(2);
  });

  it("never repeats an action after a network failure", async () => {
    httpProxy.mockResolvedValue(loginOk());
    httpsRequest.mockRejectedValue([500, new Error("socket hang up")]);

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("restart", "POST"), res);

    expect(res.statusCode).toBe(502);
    expect(httpsRequest).toHaveBeenCalledTimes(1);
  });

  it("runs an action on the configured unit, ignoring a unit in the request", async () => {
    httpProxy.mockResolvedValueOnce(loginOk());
    httpsRequest.mockResolvedValueOnce(channel(200, "exit-status=0\n"));

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("restart", "POST", { unit: "sshd.service" }), res);

    const open = openCommand();
    expect(open.spawn[2]).toContain("--no-block");
    expect(open.spawn.slice(3)).toEqual(["restart", "p2p-podman-sonarr.service"]);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, action: "restart", unit: "p2p-podman-sonarr.service" });
  });

  it("returns 403 with the output when polkit denies the action", async () => {
    httpProxy.mockResolvedValueOnce(loginOk());
    httpsRequest.mockResolvedValueOnce(
      channel(
        200,
        "Failed to stop sshd.service: Access denied as the requested operation requires interactive authentication.\nexit-status=4\n",
      ),
    );

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("stop", "POST"), res);

    expect(res.statusCode).toBe(403);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toContain("Access denied");
    expect(res.body.error).not.toContain("exit-status");
  });

  it("returns 500 for other action failures", async () => {
    httpProxy.mockResolvedValueOnce(loginOk());
    httpsRequest.mockResolvedValueOnce(channel(200, "Job failed.\nexit-status=1\n"));

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("start", "POST"), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ ok: false, action: "start", unit: "p2p-podman-sonarr.service", error: "Job failed." });
  });

  it("refuses actions sent with GET", async () => {
    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("restart", "GET"), res);

    expect(res.statusCode).toBe(403);
    expect(httpProxy).not.toHaveBeenCalled();
  });

  it("refuses actions not listed in the widget's actions and unknown verbs", async () => {
    getServiceWidget.mockResolvedValue({ ...WIDGET, actions: "[restart]" });

    const res1 = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("stop", "POST"), res1);
    expect(res1.statusCode).toBe(403);

    const res2 = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("enable", "POST"), res2);
    expect(res2.statusCode).toBe(403);

    expect(httpProxy).not.toHaveBeenCalled();
  });

  it("returns 400 for missing credentials or an invalid unit", async () => {
    getServiceWidget.mockResolvedValueOnce({ ...WIDGET, password: undefined });
    const res1 = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res1);
    expect(res1.statusCode).toBe(400);

    getServiceWidget.mockResolvedValueOnce({ ...WIDGET, unit: "--help" });
    const res2 = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res2);
    expect(res2.statusCode).toBe(400);

    const res3 = createMockRes();
    await cockpitSystemdProxyHandler({ method: "GET", query: { service: "Sonarr" } }, res3);
    expect(res3.statusCode).toBe(400);

    expect(httpProxy).not.toHaveBeenCalled();
  });

  it("never logs the password, cookie or token", async () => {
    httpProxy.mockResolvedValueOnce(loginOk("tok-secret", "cookie-secret"));
    httpsRequest.mockRejectedValue([500, new Error("socket hang up")]);

    const res = createMockRes();
    await cockpitSystemdProxyHandler(makeReq("status"), res);

    expect(res.statusCode).toBe(502);
    const logged = JSON.stringify([...logger.error.mock.calls, ...logger.debug.mock.calls, ...logger.info.mock.calls]);
    expect(logged).not.toContain("s3cret-password");
    expect(logged).not.toContain("tok-secret");
    expect(logged).not.toContain("cookie-secret");
  });

  it("parses systemctl output helpers", () => {
    expect(parseShowOutput("A=1\nB=x=y\n\n")).toEqual({ A: "1", B: "x=y" });
    expect(parseTimestamp("@1766570400")).toBe(new Date(1766570400 * 1000).toISOString());
    expect(parseTimestamp("")).toBeNull();
    expect(parseTimestamp("@0")).toBeNull();
    expect(parseTimestamp("n/a")).toBeNull();
    expect(parseActionOutput("exit-status=0\n")).toEqual({ exitStatus: 0, message: "" });
    expect(parseActionOutput("boom\nexit-status=5")).toEqual({ exitStatus: 5, message: "boom" });
    expect(parseActionOutput("garbage")).toEqual({ exitStatus: null, message: "garbage" });
  });
});
