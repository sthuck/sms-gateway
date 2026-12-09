import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { PreviewStreamResponse, Stream } from "../api/types";
import { renderStreams } from "../test/render-streams";
import { makeMessagePage, makePreview, makeStream, type MockApi } from "../test/streams-fixtures";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ api }) }));

const DEVICE_ID = "33333333-3333-4333-8333-333333333333";
const PREVIEW_PATH = "/v1/streams:preview";

function previewCalls() {
  return api.post.mock.calls.filter(([path]) => path === PREVIEW_PATH);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function mockReads(initial = makeStream()) {
  let stream = initial;
  api.patch.mockImplementation(async (_path: string, body: Partial<Stream>) => {
    stream = { ...stream, ...body };
    return stream;
  });
  api.get.mockImplementation(async (path: string) => {
    if (path.startsWith("/v1/devices")) {
      return {
        devices: [
          {
            id: DEVICE_ID,
            name: "Pixel",
            status: "active",
            created_at: "2026-11-01T00:00:00.000Z",
            last_seen_at: null,
            revoked_at: null,
          },
        ],
        next_cursor: null,
        limit: 50,
      };
    }
    if (path.startsWith(`/v1/streams/${stream.id}/messages`)) return makeMessagePage([], null);
    if (path === `/v1/streams/${stream.id}`) return stream;
    throw new Error(`unexpected GET ${path}`);
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function setup() {
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

describe("StreamBuilderPage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    for (const fn of Object.values(api)) fn.mockReset();
    api.post.mockImplementation(async (path: string) => {
      if (path === PREVIEW_PATH) return makePreview();
      throw new Error(`unexpected POST ${path}`);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides the AI mode placeholder by default", async () => {
    mockReads();
    renderStreams(api as MockApi, "/streams/new");
    expect(await screen.findByLabelText("Name")).toBeInTheDocument();
    expect(screen.queryByLabelText("Mode")).not.toBeInTheDocument();
    expect(screen.queryByText(/AI classification/i)).not.toBeInTheDocument();
  });

  it("previews the serialized draft after the debounce and shows matches", async () => {
    mockReads();
    const preview: PreviewStreamResponse = makePreview({
      evaluated: 40,
      matched: 1,
      matches: [
        {
          message_id: "44444444-4444-4444-8444-444444444444",
          sender: "BANK",
          received_at: "2026-12-02T10:00:00.000Z",
          body_snippet: "Your balance is low",
          matched_rule: { path: "rules_json[0]", type: "sender_prefix" },
        },
      ],
    });
    api.post.mockResolvedValue(preview);
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.type(screen.getByLabelText("Sender value"), "BANK");

    expect(previewCalls()).toHaveLength(0);
    await advance(200);
    expect(previewCalls()).toHaveLength(0);
    await advance(200);

    expect(previewCalls()).toEqual([
      [
        PREVIEW_PATH,
        { mode: "rules", rules_json: [{ type: "sender_equals", value: "BANK" }], limit: 200 },
        { signal: expect.any(AbortSignal) },
      ],
    ]);
    expect(await screen.findByText("Your balance is low")).toBeInTheDocument();
    const summary = screen.getByText(/evaluated/).closest("p");
    expect(summary).toHaveTextContent("Matched 1 of 40 evaluated");
    const row = screen.getByText("Your balance is low").closest("tr");
    expect(within(row as HTMLElement).getByText("BANK")).toBeInTheDocument();
    expect(within(row as HTMLElement).getByText("sender_prefix")).toBeInTheDocument();
  });

  it("does not call the preview while a condition is incomplete", async () => {
    mockReads();
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");
    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await advance(1000);
    expect(previewCalls()).toHaveLength(0);
    expect(screen.getByText("Complete every condition to see a preview.")).toBeInTheDocument();
  });

  it("ignores a stale preview response that arrives after a newer one", async () => {
    mockReads();
    const first = deferred<PreviewStreamResponse>();
    const second = deferred<PreviewStreamResponse>();
    api.post.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.type(screen.getByLabelText("Sender value"), "A");
    await advance(400);
    expect(previewCalls()).toHaveLength(1);

    await user.type(screen.getByLabelText("Sender value"), "B");
    await advance(400);
    expect(previewCalls()).toHaveLength(2);

    await act(async () => second.resolve(makePreview({ evaluated: 22, matched: 2 })));
    await act(async () => first.resolve(makePreview({ evaluated: 11, matched: 1 })));

    expect(await screen.findByText(/evaluated/)).toHaveTextContent("Matched 2 of 22 evaluated");
    expect(screen.queryByText(/Matched 1 of 11/)).not.toBeInTheDocument();
  });

  it("renders a 400 regex error inline next to the pattern input", async () => {
    mockReads();
    api.post.mockRejectedValue(
      new ApiError(400, "Invalid stream definition", {
        code: "invalid_request",
        errors: [{ path: "rules_json[0].pattern", message: "invalid regular expression" }],
      }),
    );
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.selectOptions(screen.getByLabelText("Condition type"), "body_regex");
    await user.type(screen.getByLabelText("Regex pattern"), "(");
    await advance(400);

    const input = screen.getByLabelText("Regex pattern");
    expect(await screen.findByText("invalid regular expression")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("invalid regular expression");
    expect(screen.getByText("Fix the highlighted fields to see a preview.")).toBeInTheDocument();
  });

  it("clears the inline error once a later preview succeeds", async () => {
    mockReads();
    api.post
      .mockRejectedValueOnce(
        new ApiError(400, "Invalid", {
          errors: [{ path: "rules_json[0].pattern", message: "invalid regular expression" }],
        }),
      )
      .mockResolvedValue(makePreview({ evaluated: 5, matched: 0 }));
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.selectOptions(screen.getByLabelText("Condition type"), "body_regex");
    await user.type(screen.getByLabelText("Regex pattern"), "(");
    await advance(400);
    expect(await screen.findByText("invalid regular expression")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Regex pattern"), "a)");
    await advance(400);
    await waitFor(() => {
      expect(screen.queryByText("invalid regular expression")).not.toBeInTheDocument();
    });
  });

  it("creates a stream and lands on its detail page", async () => {
    const created = makeStream({ name: "OTP codes", rules_json: [] });
    mockReads(created);
    api.post.mockImplementation(async (path: string) =>
      path === PREVIEW_PATH ? makePreview() : created,
    );
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.type(await screen.findByLabelText("Name"), "OTP codes");
    await user.click(screen.getByRole("button", { name: "Add condition" }));
    await user.selectOptions(screen.getByLabelText("Condition type"), "sim_slot");
    await user.selectOptions(screen.getByLabelText("SIM slot"), "2");
    await user.click(screen.getByRole("button", { name: "Create stream" }));

    expect(await screen.findByRole("heading", { name: "OTP codes" })).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith("/v1/streams", {
      name: "OTP codes",
      mode: "rules",
      rules_json: [{ type: "sim_slot", slot: 2 }],
    });
  });

  it("builds nested AND/OR groups and device conditions", async () => {
    const created = makeStream({ rules_json: [] });
    mockReads(created);
    api.post.mockImplementation(async (path: string) =>
      path === PREVIEW_PATH ? makePreview() : created,
    );
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.type(await screen.findByLabelText("Name"), "Nested");
    await user.click(screen.getByRole("button", { name: "Add group" }));
    const group = screen.getByRole("group", { name: "OR group" });
    await user.type(within(group).getByLabelText("Sender value"), "ACME");
    await user.click(within(group).getByRole("button", { name: "Add condition" }));
    const conditions = within(group).getAllByLabelText("Condition type");
    await user.selectOptions(conditions[1] as HTMLElement, "device");
    await user.selectOptions(within(group).getByLabelText("Device"), DEVICE_ID);
    await user.click(screen.getByRole("button", { name: "Create stream" }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/v1/streams", {
        name: "Nested",
        mode: "rules",
        rules_json: [
          {
            type: "or",
            rules: [
              { type: "sender_equals", value: "ACME" },
              { type: "device", device_id: DEVICE_ID },
            ],
          },
        ],
      });
    });
  });

  it("shows server-side save errors inline and keeps the draft", async () => {
    mockReads();
    api.post.mockImplementation(async (path: string) => {
      if (path === PREVIEW_PATH) return makePreview();
      throw new ApiError(400, "Invalid stream definition", {
        errors: [{ path: "name", message: "must be at most 120 characters" }],
      });
    });
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.type(await screen.findByLabelText("Name"), "Bad");
    await user.click(screen.getByRole("button", { name: "Add condition" }));
    await user.type(screen.getByLabelText("Sender value"), "BANK");
    await user.click(screen.getByRole("button", { name: "Create stream" }));

    expect(await screen.findByText("must be at most 120 characters")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid stream definition");
    expect(screen.getByLabelText("Name")).toHaveValue("Bad");

    await user.type(screen.getByLabelText("Name"), "!");
    expect(screen.queryByText("must be at most 120 characters")).not.toBeInTheDocument();
  });

  it("edits a stream, previews existing rules on load and patches only changed fields", async () => {
    const existing = makeStream({ name: "Bank alerts" });
    mockReads(existing);
    api.post.mockResolvedValue(makePreview({ evaluated: 9, matched: 3 }));
    const user = setup();
    renderStreams(api as MockApi, `/streams/${existing.id}/edit`);

    const name = await screen.findByLabelText("Name");
    expect(name).toHaveValue("Bank alerts");
    expect(screen.getByLabelText("Sender value")).toHaveValue("BANK");
    expect(screen.getByText(/evaluated/)).toHaveTextContent("Matched 3 of 9 evaluated");

    await user.clear(name);
    await user.type(name, "Bank alerts v2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("heading", { name: "Bank alerts v2" })).toBeInTheDocument();
    expect(api.patch).toHaveBeenCalledWith(`/v1/streams/${existing.id}`, {
      name: "Bank alerts v2",
    });
  });

  it("patches rules_json when a condition changes", async () => {
    const existing = makeStream();
    mockReads(existing);
    const user = setup();
    renderStreams(api as MockApi, `/streams/${existing.id}/edit`);

    const value = await screen.findByLabelText("Sender value");
    await user.clear(value);
    await user.type(value, "BANK2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith(`/v1/streams/${existing.id}`, {
        rules_json: [{ type: "sender_prefix", value: "BANK2" }],
      });
    });
  });

  it("aborts a superseded preview request", async () => {
    mockReads();
    api.post.mockImplementation(() => new Promise(() => {}));
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.type(screen.getByLabelText("Sender value"), "A");
    await advance(400);
    const firstSignal = previewCalls()[0]?.[2].signal as AbortSignal;
    expect(firstSignal.aborted).toBe(false);

    await user.type(screen.getByLabelText("Sender value"), "B");
    expect(firstSignal.aborted).toBe(true);
    await advance(400);
    expect((previewCalls()[1]?.[2].signal as AbortSignal).aborted).toBe(false);
  });

  it("drops a pending preview when the builder unmounts", async () => {
    mockReads();
    const user = setup();
    const { router, unmount } = renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.type(screen.getByLabelText("Sender value"), "A");
    unmount();
    await advance(1000);
    expect(previewCalls()).toHaveLength(0);
    router.dispose();
  });

  it("announces the preview summary in a polite live region", async () => {
    mockReads();
    api.post.mockResolvedValue(makePreview({ evaluated: 12, matched: 4 }));
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.type(screen.getByLabelText("Sender value"), "A");
    await advance(400);

    const status = await screen.findByText("Matched", { exact: false });
    const region = status.closest("[aria-live]");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveTextContent("Matched 4 of 12 evaluated");
  });

  it("clears stale matches when a later preview fails without field errors", async () => {
    mockReads();
    api.post
      .mockResolvedValueOnce(
        makePreview({
          evaluated: 5,
          matched: 1,
          matches: [
            {
              message_id: "44444444-4444-4444-8444-444444444444",
              sender: "BANK",
              received_at: "2026-12-02T10:00:00.000Z",
              body_snippet: "old draft match",
              matched_rule: null,
            },
          ],
        }),
      )
      .mockRejectedValueOnce(new ApiError(500, "Preview exploded"));
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.type(screen.getByLabelText("Sender value"), "A");
    await advance(400);
    expect(await screen.findByText("old draft match")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Sender value"), "B");
    await advance(400);
    expect(await screen.findByRole("alert")).toHaveTextContent("Preview exploded");
    expect(screen.queryByText("old draft match")).not.toBeInTheDocument();
    expect(screen.queryByText(/evaluated/)).not.toBeInTheDocument();
  });

  it("keeps the draft and skips reloading when saving fails on a network error", async () => {
    mockReads();
    api.post.mockImplementation(async (path: string) => {
      if (path === PREVIEW_PATH) return makePreview();
      throw new TypeError("Failed to fetch");
    });
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.type(await screen.findByLabelText("Name"), "Offline");
    await user.click(screen.getByRole("button", { name: "Add condition" }));
    await user.type(screen.getByLabelText("Sender value"), "BANK");
    await advance(400);
    const getsBefore = api.get.mock.calls.length;
    const previewsBefore = previewCalls().length;

    await user.click(screen.getByRole("button", { name: "Create stream" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server");
    expect(screen.getByLabelText("Name")).toHaveValue("Offline");
    expect(screen.getByLabelText("Sender value")).toHaveValue("BANK");
    expect(api.get.mock.calls).toHaveLength(getsBefore);
    expect(previewCalls()).toHaveLength(previewsBefore);
  });

  it("keeps DOM identity of keyword inputs and conditions when siblings are removed", async () => {
    mockReads();
    const user = setup();
    renderStreams(api as MockApi, "/streams/new");

    await user.click(await screen.findByRole("button", { name: "Add condition" }));
    await user.selectOptions(screen.getByLabelText("Condition type"), "body_keyword");
    await user.click(screen.getByRole("button", { name: "Add keyword" }));
    const secondKeyword = screen.getByLabelText("Keyword 2");
    await user.click(screen.getAllByRole("button", { name: "Remove keyword" })[0] as HTMLElement);
    expect(screen.getByLabelText("Keyword 1")).toBe(secondKeyword);

    await user.click(screen.getByRole("button", { name: "Remove condition" }));
    await user.click(screen.getByRole("button", { name: "Add condition" }));
    await user.click(screen.getAllByRole("button", { name: "Add condition" })[0] as HTMLElement);
    const [first, second] = screen.getAllByLabelText("Sender value");
    await user.type(first as HTMLElement, "one");
    await user.type(second as HTMLElement, "two");
    await user.click(screen.getAllByRole("button", { name: "Remove condition" })[0] as HTMLElement);
    expect(screen.getByLabelText("Sender value")).toBe(second);
    expect(screen.getByLabelText("Sender value")).toHaveValue("two");
  });

  describe("conditions are required for rules and hybrid streams (STH-105)", () => {
    const REQUIRED = "Add at least one condition.";
    // The fieldset and the rule group are both named "Conditions"; this is the rule group.
    const conditions = () =>
      screen
        .getAllByRole("group", { name: "Conditions" })
        .find((element) => element.classList.contains("rule-root")) as HTMLElement;

    it("does not show the message on a fresh form, then blocks saving a new rules draft", async () => {
      mockReads();
      const user = setup();
      renderStreams(api as MockApi, "/streams/new");

      await user.type(await screen.findByLabelText("Name"), "No rules");
      expect(screen.queryByText(REQUIRED)).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Create stream" }));

      expect(await within(conditions()).findByText(REQUIRED)).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(REQUIRED);
      expect(conditions()).toHaveAccessibleDescription(REQUIRED);
      expect(api.post.mock.calls.filter(([path]) => path === "/v1/streams")).toHaveLength(0);

      await user.click(screen.getByRole("button", { name: "Add condition" }));
      await waitFor(() => expect(screen.queryByText(REQUIRED)).not.toBeInTheDocument());
    });

    it("blocks saving a hybrid stream that has no conditions", async () => {
      const hybrid = makeStream({ mode: "hybrid", rules_json: [] });
      mockReads(hybrid);
      const user = setup();
      renderStreams(api as MockApi, `/streams/${hybrid.id}/edit`);

      const name = await screen.findByLabelText("Name");
      await user.clear(name);
      await user.type(name, "Renamed hybrid");
      await user.click(screen.getByRole("button", { name: "Save changes" }));

      expect(await within(conditions()).findByText(REQUIRED)).toBeInTheDocument();
      expect(api.patch).not.toHaveBeenCalled();
    });

    it("blocks saving after the last condition is removed on edit", async () => {
      const existing = makeStream();
      mockReads(existing);
      const user = setup();
      renderStreams(api as MockApi, `/streams/${existing.id}/edit`);

      await user.click(await screen.findByRole("button", { name: "Remove condition" }));
      expect(await within(conditions()).findByText(REQUIRED)).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Save changes" }));

      expect(api.patch).not.toHaveBeenCalled();
      expect(screen.queryByRole("heading", { name: existing.name })).not.toBeInTheDocument();
    });

    it("lets an AI stream save with no conditions", async () => {
      const ai = makeStream({ mode: "ai", rules_json: [], ai_prompt: "codes" });
      mockReads(ai);
      const user = setup();
      renderStreams(api as MockApi, `/streams/${ai.id}/edit`);

      const name = await screen.findByLabelText("Name");
      await user.clear(name);
      await user.type(name, "AI renamed");
      await user.click(screen.getByRole("button", { name: "Save changes" }));

      await waitFor(() => {
        expect(api.patch).toHaveBeenCalledWith(`/v1/streams/${ai.id}`, { name: "AI renamed" });
      });
      expect(screen.queryByText(REQUIRED)).not.toBeInTheDocument();
    });

    it.each(["rules", "rules_json"])(
      "renders a server 400 at path '%s' inline at the conditions, not in the summary",
      async (path) => {
        mockReads();
        api.post.mockImplementation(async (apiPath: string) => {
          if (apiPath === PREVIEW_PATH) return makePreview();
          throw new ApiError(400, "Invalid stream definition", {
            code: "invalid_request",
            errors: [{ path, message: "at least one rule is required" }],
          });
        });
        const user = setup();
        renderStreams(api as MockApi, "/streams/new");

        await user.type(await screen.findByLabelText("Name"), "Server says no");
        await user.click(screen.getByRole("button", { name: "Add condition" }));
        await user.type(screen.getByLabelText("Sender value"), "BANK");
        await user.click(screen.getByRole("button", { name: "Create stream" }));

        const message = await within(conditions()).findByText("at least one rule is required");
        expect(message).toBeInTheDocument();
        expect(conditions()).toHaveAccessibleDescription("at least one rule is required");
        expect(screen.queryByText(new RegExp(`^${path}:`))).not.toBeInTheDocument();
      },
    );
  });
});
