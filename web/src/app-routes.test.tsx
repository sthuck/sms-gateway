import { act, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRoutes } from "./app-routes";

const me = {
  id: "u1",
  email: "owner@example.com",
  mfa_enrolled: true,
  display_name: null,
  last_auth_method: "oidc",
  auth_method: "session",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const unauthorized = { code: "unauthorized", title: "Unauthorized", status: 401 };

function renderApp(path: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

describe("app routes (data router)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends anonymous visitors to the login page", async () => {
    fetchMock.mockImplementation(async () => json(401, unauthorized));
    const router = renderApp("/inbox");
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/login");
  });

  it("renders existing pages and the Streams nav link when signed in", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/me")) return json(200, me);
      if (url.includes("/v1/devices"))
        return json(200, { devices: [], next_cursor: null, limit: 50 });
      throw new Error(`unexpected ${url}`);
    });
    renderApp("/devices");
    expect(await screen.findByRole("heading", { name: "Devices" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Streams" })).toHaveAttribute("href", "/streams");
  });

  it("serves the streams list route behind auth", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/me")) return json(200, me);
      if (url.includes("/v1/streams")) return json(200, { streams: [], limit: 100 });
      throw new Error(`unexpected ${url}`);
    });
    renderApp("/streams");
    expect(await screen.findByText("No streams yet.")).toBeInTheDocument();
  });

  it("clears the session and redirects to login when a streams loader gets a 401", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/me")) return json(200, me);
      if (url.includes("/v1/devices"))
        return json(200, { devices: [], next_cursor: null, limit: 50 });
      if (url.includes("/v1/streams")) return json(401, unauthorized);
      throw new Error(`unexpected ${url}`);
    });
    const router = renderApp("/devices");
    await screen.findByRole("heading", { name: "Devices" });

    await act(async () => {
      await router.navigate("/streams");
    });
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/login");
  });

  it("keeps the session on a 5xx from a streams loader", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/me")) return json(200, me);
      if (url.includes("/v1/devices"))
        return json(200, { devices: [], next_cursor: null, limit: 50 });
      if (url.includes("/v1/streams"))
        return json(500, {
          code: "internal_error",
          title: "Internal",
          status: 500,
          retryable: true,
        });
      throw new Error(`unexpected ${url}`);
    });
    const router = renderApp("/devices");
    await screen.findByRole("heading", { name: "Devices" });

    await act(async () => {
      await router.navigate("/streams");
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/streams");
    expect(screen.getByText("owner@example.com")).toBeInTheDocument();
  });
});
