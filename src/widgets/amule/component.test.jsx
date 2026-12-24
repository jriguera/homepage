// @vitest-environment jsdom

import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "test-utils/render-with-providers";
import { expectBlockValue } from "test-utils/widget-assertions";

const { useWidgetAPI } = vi.hoisted(() => ({ useWidgetAPI: vi.fn() }));

vi.mock("utils/proxy/use-widget-api", () => ({ default: useWidgetAPI }));

import Component from "./component";

describe("widgets/amule/component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders placeholders while loading", () => {
    useWidgetAPI.mockReturnValue({ data: undefined, error: undefined });

    const { container } = renderWithProviders(<Component service={{ widget: { type: "amule" } }} />, {
      settings: { hideErrors: false },
    });

    expect(container.querySelectorAll(".service-block")).toHaveLength(4);
    expect(screen.getByText("amule.download")).toBeInTheDocument();
    expect(screen.getByText("amule.upload")).toBeInTheDocument();
    expect(screen.getByText("amule.downloading")).toBeInTheDocument();
    expect(screen.getByText("amule.queue")).toBeInTheDocument();
  });

  it("renders error UI when the widget API errors", () => {
    useWidgetAPI.mockReturnValue({ data: undefined, error: { message: "nope" } });

    renderWithProviders(<Component service={{ widget: { type: "amule" } }} />, { settings: { hideErrors: false } });

    expect(screen.getAllByText(/widget\.api_error/i).length).toBeGreaterThan(0);
  });

  it("renders speeds and file counts from the proxy response", () => {
    useWidgetAPI.mockReturnValue({
      data: { download_speed: 2048, upload_speed: 512, downloading: 3, queue: 7 },
      error: undefined,
    });

    const { container } = renderWithProviders(<Component service={{ widget: { type: "amule" } }} />, {
      settings: { hideErrors: false },
    });

    expectBlockValue(container, "amule.download", 2048);
    expectBlockValue(container, "amule.upload", 512);
    expectBlockValue(container, "amule.downloading", 3);
    expectBlockValue(container, "amule.queue", 7);
  });
});
