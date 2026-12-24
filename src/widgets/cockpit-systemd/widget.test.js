import { describe, expect, it } from "vitest";

import { expectWidgetConfigShape } from "test-utils/widget-config";

import widget from "./widget";

describe("cockpit-systemd widget config", () => {
  it("exports a valid widget config", () => {
    expectWidgetConfigShape(widget);
  });

  it("only allows actions through POST", () => {
    expect(widget.mappings.status.method).toBeUndefined();
    expect(widget.mappings.start.method).toBe("POST");
    expect(widget.mappings.stop.method).toBe("POST");
    expect(widget.mappings.restart.method).toBe("POST");
  });
});
