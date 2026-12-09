import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { config } from "../../config";
import { StreamModeField } from "./StreamModeField";

describe("StreamModeField", () => {
  it("is hidden when the AI flag is off", () => {
    const { container } = render(
      <StreamModeField mode="rules" aiEnabled={false} onChange={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the AI placeholder when the flag is on", () => {
    render(<StreamModeField mode="rules" aiEnabled onChange={vi.fn()} />);
    expect(screen.getByLabelText("Mode")).toBeInTheDocument();
    expect(screen.getByText(/AI classification is not available yet/)).toBeInTheDocument();
  });

  it("defaults the build-time flag to off", () => {
    expect(config.streamsAiEnabled).toBe(false);
  });
});
