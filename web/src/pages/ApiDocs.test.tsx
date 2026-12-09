import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { parse } from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRoutes } from "../app-routes";
import { installFakeApi, makeFakeState } from "../test/fake-api";
import { ApiDocsPage } from "./ApiDocsPage";

const origin = window.location.origin;

const specOperations = () => {
  const spec = parse(
    readFileSync(resolve(process.cwd(), "../docs/contracts/user-api.yaml"), "utf8"),
  ) as { paths: Record<string, Record<string, unknown>> };
  return Object.values(spec.paths).flatMap((item) =>
    ["get", "post", "put", "patch", "delete"].filter((method) => method in item),
  ).length;
};

function renderPage() {
  return render(
    <MemoryRouter>
      <ApiDocsPage />
    </MemoryRouter>,
  );
}

describe("API & MCP docs page", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  it("has getting started, MCP, Cloudflare Access and reference sections", async () => {
    renderPage();

    for (const name of ["Getting started", "MCP", "Behind Cloudflare Access", "API reference"]) {
      expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "Tokens page" })).toHaveAttribute("href", "/tokens");
    expect(screen.getByText(origin, { selector: "code" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 3, name: "Streams" })).toBeInTheDocument();
  });

  it("shows curl examples with the right params, using the page origin and a placeholder token", async () => {
    renderPage();
    await screen.findByRole("heading", { level: 3, name: "Streams" });

    const listStreams = screen.getByLabelText("curl: list streams");
    expect(listStreams).toHaveTextContent(`${origin}/v1/streams?limit=50`);
    expect(screen.getByLabelText("curl: read stream messages")).toHaveTextContent(
      `${origin}/v1/streams/<STREAM_ID>/messages?limit=50`,
    );
    expect(screen.getByLabelText("curl: next page of messages")).toHaveTextContent(
      "cursor=<NEXT_CURSOR>",
    );
    expect(screen.getByLabelText("curl: search stream messages")).toHaveTextContent("q=code");
    expect(screen.getByLabelText("curl: resume from a cursor")).toHaveTextContent("order=sequence");
  });

  it("never embeds a real token anywhere on the page", async () => {
    const { container } = renderPage();
    await screen.findByRole("heading", { level: 3, name: "Streams" });

    expect(container.textContent).toContain("Bearer <YOUR_TOKEN>");
    expect(container.textContent).not.toMatch(/smsg_pat_[0-9a-f-]{8,}/i);
  });

  it("documents MCP: URL, header, tools from docs/mcp.md and the config snippets", () => {
    renderPage();

    const mcp = screen.getByRole("region", { name: "MCP" });
    expect(within(mcp).getByText(`${origin}/mcp`, { selector: "code" })).toBeInTheDocument();
    for (const tool of ["list_streams", "get_stream_messages", "search_stream"]) {
      expect(within(mcp).getByText(tool)).toBeInTheDocument();
    }
    expect(
      within(mcp).getByText(/Own streams and streams shared with the caller\./),
    ).toBeInTheDocument();
    for (const label of [
      "MCP config: generic JSON",
      "MCP config: Claude Desktop / Claude Code",
      "MCP config: Cursor",
    ]) {
      const snippet = within(mcp).getByLabelText(label);
      expect(snippet).toHaveTextContent(`"url": "${origin}/mcp"`);
      expect(snippet).toHaveTextContent('"Authorization": "Bearer <YOUR_TOKEN>"');
    }
  });

  it("explains the Cloudflare Access headers shown on the Tokens page", () => {
    renderPage();
    const note = screen.getByRole("region", { name: "Behind Cloudflare Access" });
    expect(note).toHaveTextContent("Required tunnel access headers");
    expect(within(note).getByLabelText("curl with Cloudflare Access headers")).toHaveTextContent(
      "CF-Access-Client-Secret: <ACCESS_CLIENT_SECRET>",
    );
  });

  it("gives every snippet a Copy button that copies exactly that snippet", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("heading", { level: 3, name: "Streams" });
    // userEvent installs its own clipboard stub; point it at our spy again.
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const snippets = screen.getAllByRole("figure");
    const copyButtons = screen.getAllByRole("button", { name: /^Copy / });
    expect(snippets.length).toBeGreaterThanOrEqual(10);
    expect(copyButtons).toHaveLength(snippets.length);

    const searchCurl = screen.getByLabelText("curl: search stream messages").textContent;
    await user.click(screen.getByRole("button", { name: "Copy curl: search stream messages" }));

    expect(writeText).toHaveBeenCalledExactlyOnceWith(searchCurl);
    expect(
      await screen.findByText("curl: search stream messages copied to clipboard"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy curl: search stream messages" }),
    ).toHaveTextContent("Copied");
  });

  it("tells the user when the clipboard is unavailable", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const user = userEvent.setup();
    renderPage();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    await user.click(screen.getByRole("button", { name: "Copy curl: list streams" }));

    expect(await screen.findByText(/Copy failed/)).toBeInTheDocument();
  });

  it("lists every endpoint of the OpenAPI spec in the reference", async () => {
    renderPage();
    const reference = screen.getByRole("region", { name: "API reference" });

    const cards = await within(reference).findAllByRole("article");
    expect(cards).toHaveLength(specOperations());
    expect(within(reference).getByText("/v1/streams/{id}/messages")).toBeInTheDocument();
    expect(within(reference).getByText("/v1/ai-optouts/{id}")).toBeInTheDocument();

    const messages = cards.find((card) => card.textContent?.includes("/v1/streams/{id}/messages"));
    expect(messages).toHaveTextContent("StreamMessageList");
    expect(messages).toHaveTextContent("Auth: session, OIDC JWT, PAT");
    expect(within(messages as HTMLElement).getByText("cursor")).toBeInTheDocument();
    expect(within(messages as HTMLElement).getByText("q")).toBeInTheDocument();
  });
});

describe("API & MCP docs in the app", () => {
  beforeEach(() => {
    installFakeApi(makeFakeState());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is linked from the nav and served at /docs", async () => {
    const router = createMemoryRouter(
      createAppRoutes({ sharingEnabled: false, aiEnabled: false }),
      {
        initialEntries: ["/"],
      },
    );
    const user = userEvent.setup();
    render(<RouterProvider router={router} />);

    const link = await screen.findByRole("link", { name: "API & MCP" });
    expect(link).toHaveAttribute("href", "/docs");
    await user.click(link);

    expect(await screen.findByRole("heading", { level: 1, name: "API & MCP" })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe("/docs"));
  });
});
