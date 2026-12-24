// @vitest-environment jsdom

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "test-utils/render-with-providers";
import { expectBlockValue } from "test-utils/widget-assertions";

const { useWidgetAPI } = vi.hoisted(() => ({ useWidgetAPI: vi.fn() }));

vi.mock("utils/proxy/use-widget-api", () => ({ default: useWidgetAPI }));

import Component from "./component";

const BASE_WIDGET = {
  type: "cockpit-systemd",
  unit: "p2p-podman-sonarr",
  service_name: "Sonarr",
  service_group: "Media",
  index: 1,
};

function status(activeState, extra = {}) {
  return {
    unit: "p2p-podman-sonarr.service",
    loadState: "loaded",
    activeState,
    subState: activeState === "active" ? "running" : "dead",
    since: activeState === "active" ? new Date(Date.now() - 3600 * 1000).toISOString() : null,
    description: "Sonarr",
    mainPid: 1,
    ...extra,
  };
}

function renderWidget(data, widget = {}, mutate = vi.fn()) {
  useWidgetAPI.mockReturnValue({ data, error: undefined, mutate });
  const service = { widget: { ...BASE_WIDGET, ...widget } };
  return { mutate, ...renderWithProviders(<Component service={service} />, { settings: { hideErrors: false } }) };
}

function button(action) {
  return screen.getByRole("button", { name: new RegExp(`cockpit-systemd.${action}`) });
}

describe("widgets/cockpit-systemd/component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    window.confirm = vi.fn(() => true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders placeholders and disabled buttons while loading", () => {
    const { container } = renderWidget(undefined);

    expect(container.querySelectorAll(".service-block")).toHaveLength(3);
    expect(screen.getByText("cockpit-systemd.status")).toBeInTheDocument();
    expect(button("start")).toBeDisabled();
    expect(button("stop")).toBeDisabled();
    expect(button("restart")).toBeDisabled();
  });

  it("polls the status endpoint with the configured refresh interval", () => {
    renderWidget(undefined, { refreshInterval: 5000 });
    expect(useWidgetAPI).toHaveBeenCalledWith(expect.objectContaining({ unit: "p2p-podman-sonarr" }), "status", {
      refreshInterval: 5000,
    });
  });

  it("shows the state and enables Stop/Restart for an active unit", () => {
    const { container } = renderWidget(status("active"));

    expectBlockValue(container, "cockpit-systemd.status", "cockpit-systemd.active");
    expectBlockValue(container, "cockpit-systemd.substate", "running");
    expectBlockValue(container, "cockpit-systemd.since", "3600");
    expect(screen.getByText("cockpit-systemd.active").className).toContain("text-emerald-500");
    expect(button("start")).toBeDisabled();
    expect(button("stop")).toBeEnabled();
    expect(button("restart")).toBeEnabled();
  });

  it("disables Stop for an inactive or failed unit", () => {
    renderWidget(status("failed"));

    expect(screen.getByText("cockpit-systemd.failed").className).toContain("text-rose-500");
    expect(button("start")).toBeEnabled();
    expect(button("stop")).toBeDisabled();
    expect(button("restart")).toBeEnabled();
  });

  it("shows 'unit not found' and no enabled buttons for a missing unit", () => {
    const { container } = renderWidget(status("inactive", { loadState: "not-found" }));

    expectBlockValue(container, "cockpit-systemd.status", "cockpit-systemd.not_found");
    expect(button("start")).toBeDisabled();
    expect(button("restart")).toBeDisabled();
  });

  it("renders only the configured actions, and none for an empty list", () => {
    renderWidget(status("active"), { actions: ["restart"] });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(button("restart")).toBeInTheDocument();
  });

  it("renders no buttons when actions is empty", () => {
    renderWidget(status("active"), { actions: "[]" });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("asks for confirmation and does nothing when cancelled", async () => {
    window.confirm = vi.fn(() => false);
    renderWidget(status("active"));

    fireEvent.click(button("stop"));

    expect(window.confirm).toHaveBeenCalledWith("cockpit-systemd.confirm");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("does not ask for confirmation for Start by default", async () => {
    global.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    renderWidget(status("inactive"));

    await act(async () => {
      fireEvent.click(button("start"));
    });

    expect(window.confirm).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("POSTs the action, shows a spinner while in flight and refreshes twice", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let resolveFetch;
    global.fetch.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const { mutate } = renderWidget(status("active"));

    fireEvent.click(button("restart"));

    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe("/api/services/proxy?group=Media&service=Sonarr&index=1&endpoint=restart");
    expect(init).toEqual({ method: "POST" });
    expect(screen.getByTestId("cockpit-systemd-spinner")).toBeInTheDocument();
    expect(button("stop")).toBeDisabled();

    await act(async () => {
      resolveFetch({ ok: true, status: 200, json: async () => ({ ok: true, action: "restart" }) });
    });

    expect(mutate).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("cockpit-systemd-spinner")).not.toBeInTheDocument();
  });

  it("shows an action error inline and clears it after a successful action", async () => {
    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({ ok: false, error: "Access denied as the requested operation requires interactive" }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true }) });
    renderWidget(status("active"));

    await act(async () => {
      fireEvent.click(button("restart"));
    });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Access denied"));

    await act(async () => {
      fireEvent.click(button("restart"));
    });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("renders the standard widget error when the status fetch fails", () => {
    useWidgetAPI.mockReturnValue({ data: undefined, error: { message: "nope" }, mutate: vi.fn() });
    renderWithProviders(<Component service={{ widget: BASE_WIDGET }} />, { settings: { hideErrors: false } });

    expect(screen.getAllByText(/widget\.api_error/i).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
