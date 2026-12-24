import { beforeEach, describe, expect, it, vi } from "vitest";

import createMockRes from "test-utils/create-mock-res";

const { AmuleClient, client, getServiceWidget, logger } = vi.hoisted(() => {
  const client = {
    connect: vi.fn(),
    getStats: vi.fn(),
    getDownloadQueue: vi.fn(),
    close: vi.fn(),
  };
  return {
    client,
    // Must be a regular function so it can be called with `new`
    AmuleClient: vi.fn(function AmuleClientMock() {
      return client;
    }),
    getServiceWidget: vi.fn(),
    logger: { debug: vi.fn(), error: vi.fn() },
  };
});

vi.mock("amule-ec-node", () => ({ default: AmuleClient }));
vi.mock("utils/config/service-helpers", () => ({ default: getServiceWidget }));
vi.mock("utils/logger", () => ({ default: () => logger }));

import amuleProxyHandler from "./proxy";

function makeReq() {
  return { query: { group: "g", service: "svc", index: "0" } };
}

describe("widgets/amule/proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.connect.mockResolvedValue(undefined);
  });

  it("returns 400 when group or service is missing", async () => {
    const res = createMockRes();

    await amuleProxyHandler({ query: { service: "svc" } }, res);

    expect(res.statusCode).toBe(400);
    expect(AmuleClient).not.toHaveBeenCalled();
  });

  it("returns 400 when server or password is missing", async () => {
    getServiceWidget.mockResolvedValueOnce({ password: "pw" });
    const res1 = createMockRes();
    await amuleProxyHandler(makeReq(), res1);
    expect(res1.statusCode).toBe(400);

    getServiceWidget.mockResolvedValueOnce({ server: "amule:4712" });
    const res2 = createMockRes();
    await amuleProxyHandler(makeReq(), res2);
    expect(res2.statusCode).toBe(400);

    expect(AmuleClient).not.toHaveBeenCalled();
  });

  it("returns speeds and counts, then closes the connection", async () => {
    getServiceWidget.mockResolvedValue({ server: "amule.local:4713", password: "pw" });
    client.getStats.mockResolvedValue({ EC_TAG_STATS_DL_SPEED: 2048, EC_TAG_STATS_UL_SPEED: "512" });
    client.getDownloadQueue.mockResolvedValue([{ speed: 100 }, { speed: 0 }, {}, { speed: 5 }]);

    const res = createMockRes();
    await amuleProxyHandler(makeReq(), res);

    expect(AmuleClient).toHaveBeenCalledWith("amule.local", 4713, "pw", {
      autoReconnect: false,
      requestTimeout: 10000,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ download_speed: 2048, upload_speed: 512, downloading: 2, queue: 2 });
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it("defaults the port and passes encryption / legacy auth options", async () => {
    getServiceWidget.mockResolvedValue({
      server: "10.0.0.5",
      password: "pw",
      encryption: "prefer",
      legacyAuth: true,
    });
    client.getStats.mockResolvedValue({});
    client.getDownloadQueue.mockResolvedValue([]);

    const res = createMockRes();
    await amuleProxyHandler(makeReq(), res);

    expect(AmuleClient).toHaveBeenCalledWith("10.0.0.5", 4712, "pw", {
      autoReconnect: false,
      requestTimeout: 10000,
      encryption: "prefer",
      allowLegacyAuth: ["10.0.0.5"],
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ download_speed: 0, upload_speed: 0, downloading: 0, queue: 0 });
  });

  it("returns 500 and closes the client when the connection fails", async () => {
    getServiceWidget.mockResolvedValue({ server: "amule:4712", password: "bad" });
    client.connect.mockRejectedValue(new Error("auth failed"));

    const res = createMockRes();
    await amuleProxyHandler(makeReq(), res);

    expect(res.statusCode).toBe(500);
    expect(res.body.error).toContain("auth failed");
    expect(client.close).toHaveBeenCalledTimes(1);
    expect(client.getStats).not.toHaveBeenCalled();
  });

  it("returns 500 and closes the client when a request fails", async () => {
    getServiceWidget.mockResolvedValue({ server: "amule:4712", password: "pw" });
    client.getStats.mockRejectedValue(new Error("timeout"));

    const res = createMockRes();
    await amuleProxyHandler(makeReq(), res);

    expect(res.statusCode).toBe(500);
    expect(res.body.error).toContain("timeout");
    expect(client.close).toHaveBeenCalledTimes(1);
  });
});
