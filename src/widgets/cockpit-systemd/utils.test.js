import { describe, expect, it } from "vitest";

import { DEFAULT_ACTIONS, DEFAULT_CONFIRM, normalizeUnit, parseActions } from "./utils";

describe("widgets/cockpit-systemd/utils", () => {
  it("normalizes unit names", () => {
    expect(normalizeUnit("p2p-podman-sonarr")).toBe("p2p-podman-sonarr.service");
    expect(normalizeUnit(" sshd.service ")).toBe("sshd.service");
    expect(normalizeUnit("getty@tty1.service")).toBe("getty@tty1.service");
    expect(normalizeUnit("backup.timer")).toBe("backup.timer");
    expect(normalizeUnit("foo\\x2dbar.service")).toBe("foo\\x2dbar.service");
  });

  it("rejects missing or unsafe unit names", () => {
    expect(normalizeUnit(undefined)).toBeNull();
    expect(normalizeUnit("")).toBeNull();
    expect(normalizeUnit("--help")).toBeNull();
    expect(normalizeUnit("a b.service")).toBeNull();
    expect(normalizeUnit("x.service; rm -rf /")).toBeNull();
    expect(normalizeUnit("$(id).service")).toBeNull();
  });

  it("parses action lists from arrays and label strings", () => {
    expect(parseActions(undefined, DEFAULT_ACTIONS)).toEqual(["start", "stop", "restart"]);
    expect(parseActions(undefined, DEFAULT_CONFIRM)).toEqual(["stop", "restart"]);
    expect(parseActions(["restart", "start"], DEFAULT_ACTIONS)).toEqual(["start", "restart"]);
    expect(parseActions([], DEFAULT_ACTIONS)).toEqual([]);
    expect(parseActions("[]", DEFAULT_CONFIRM)).toEqual([]);
    expect(parseActions('["stop"]', DEFAULT_ACTIONS)).toEqual(["stop"]);
    expect(parseActions("[start, stop]", DEFAULT_ACTIONS)).toEqual(["start", "stop"]);
    expect(parseActions("restart,stop", DEFAULT_ACTIONS)).toEqual(["stop", "restart"]);
    expect(parseActions(["Start", "kill", "enable"], DEFAULT_ACTIONS)).toEqual(["start"]);
  });
});
