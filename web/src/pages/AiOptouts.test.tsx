import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRoutes } from "../app-routes";
import {
  FAKE_OPTOUT_CAP,
  installFakeApi,
  makeFakeState,
  requestedPaths,
  type FakeApiState,
} from "../test/fake-api";
import { makeAiOptout } from "../test/streams-fixtures";

function renderPage(path = "/settings/ai-optouts") {
  const router = createMemoryRouter(createAppRoutes({ sharingEnabled: false, aiEnabled: true }), {
    initialEntries: [path],
  });
  render(<RouterProvider router={router} />);
  return router;
}

const senderInput = () => screen.findByLabelText("Sender");

describe("AI opt-out settings", () => {
  let state: FakeApiState;
  let fetchMock: ReturnType<typeof installFakeApi>;

  beforeEach(() => {
    state = makeFakeState({
      aiOptouts: [
        makeAiOptout({ id: "o1", pattern: "Bank*", normalized: "bank*" }),
        makeAiOptout({ id: "o2", pattern: "+1 555 123 4567", normalized: "+15551234567" }),
      ],
    });
    fetchMock = installFakeApi(state);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is reachable from the main nav", async () => {
    renderPage("/");
    const link = await screen.findByRole("link", { name: "AI opt-outs" });
    expect(link).toHaveAttribute("href", "/settings/ai-optouts");
  });

  it("lists opt-outs with their match key", async () => {
    renderPage();

    const section = await screen.findByRole("region", { name: "Opted-out senders" });
    const items = within(section).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Bank*");
    expect(items[0]).toHaveTextContent("bank*");
    expect(items[1]).toHaveTextContent("+1 555 123 4567");
    expect(items[1]).toHaveTextContent("+15551234567");
    expect(
      within(items[0] as HTMLElement).getByRole("button", { name: "Remove opt-out Bank*" }),
    ).toBeInTheDocument();
    expect(requestedPaths(fetchMock)).toContain("GET /v1/ai-optouts");
  });

  it("shows a clear empty state when there are no opt-outs", async () => {
    state.aiOptouts = [];
    renderPage();

    expect(await screen.findByText(/No sender opt-outs yet/)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("adds an opt-out, lists it first, clears the field and confirms", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(await senderInput(), "  Alerts*  ");
    await user.click(screen.getByRole("button", { name: "Add opt-out" }));

    const section = screen.getByRole("region", { name: "Opted-out senders" });
    await waitFor(() => expect(within(section).getAllByRole("listitem")).toHaveLength(3));
    expect(within(section).getAllByRole("listitem")[0]).toHaveTextContent("Alerts*");
    expect(within(section).getAllByRole("listitem")[0]).toHaveTextContent("alerts*");
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ pattern: "Alerts*" });
    expect(screen.getByLabelText("Sender")).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent("Opted out Alerts*.");
    expect(screen.getByRole("button", { name: "Add opt-out" })).toBeDisabled();

    await user.type(screen.getByLabelText("Sender"), "Next");
    expect(screen.getByLabelText("Sender")).toHaveValue("Next");
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("shows server 400 field errors inline at the sender input", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(await senderInput(), "bad<script>");
    await user.click(screen.getByRole("button", { name: "Add opt-out" }));

    const message = await screen.findByText("Pattern has invalid characters or length");
    const input = screen.getByLabelText("Sender");
    expect(message).toHaveAttribute("id", "error-ai-optout-pattern");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(/Pattern has invalid characters or length/);
    expect(input).toHaveValue("bad<script>");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);

    await user.type(input, "!");
    expect(screen.queryByText("Pattern has invalid characters or length")).not.toBeInTheDocument();
  });

  it("shows a 409 duplicate inline and keeps the list unchanged", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(await senderInput(), "BANK*");
    await user.click(screen.getByRole("button", { name: "Add opt-out" }));

    expect(await screen.findByText("Opt-out pattern already exists")).toBeInTheDocument();
    expect(screen.getByLabelText("Sender")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows the per-owner cap inline", async () => {
    state.aiOptouts = Array.from({ length: FAKE_OPTOUT_CAP }, (_, i) =>
      makeAiOptout({ id: `c${i}`, pattern: `Cap${i}`, normalized: `cap${i}` }),
    );
    const user = userEvent.setup();
    renderPage();

    await user.type(await senderInput(), "OneMore");
    await user.click(screen.getByRole("button", { name: "Add opt-out" }));

    expect(
      await screen.findByText(`At most ${FAKE_OPTOUT_CAP} AI opt-outs per owner`),
    ).toBeInTheDocument();
  });

  it("removes an opt-out only after confirmation", async () => {
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Remove opt-out Bank*" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(requestedPaths(fetchMock)).not.toContain("DELETE /v1/ai-optouts/o1");

    await user.click(screen.getByRole("button", { name: "Remove opt-out Bank*" }));

    const section = screen.getByRole("region", { name: "Opted-out senders" });
    await waitFor(() => expect(within(section).queryByText("Bank*")).not.toBeInTheDocument());
    expect(requestedPaths(fetchMock)).toContain("DELETE /v1/ai-optouts/o1");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("shows the empty state after removing the last opt-out", async () => {
    state.aiOptouts = [makeAiOptout({ id: "only", pattern: "Solo", normalized: "solo" })];
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Remove opt-out Solo" }));

    expect(await screen.findByText(/No sender opt-outs yet/)).toBeInTheDocument();
  });

  it("handles a remove that finds the opt-out already gone (404)", async () => {
    state.aiOptoutsGone.add("o1");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Remove opt-out Bank*" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("already removed");
  });

  it("shows an inline error with a retry when the list cannot load", async () => {
    state.aiOptoutsFailure = 500;
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load opt-outs");
    expect(screen.getByRole("heading", { name: "AI opt-outs" })).toBeInTheDocument();
    expect(screen.getByLabelText("Sender")).toBeInTheDocument();

    state.aiOptoutsFailure = null;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    const section = screen.getByRole("region", { name: "Opted-out senders" });
    expect(await within(section).findByText("Bank*")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps Add disabled for a blank sender and never calls the API", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(await senderInput(), "   ");

    expect(screen.getByRole("button", { name: "Add opt-out" })).toBeDisabled();
    expect(requestedPaths(fetchMock).filter((p) => p.startsWith("POST /v1/ai-optouts"))).toEqual(
      [],
    );
  });
});
