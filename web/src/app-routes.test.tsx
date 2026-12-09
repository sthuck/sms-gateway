import { act, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import userEvent from "@testing-library/user-event";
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
    sessionStorage.clear();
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

  it("sends an anonymous deep link to /streams to login and remembers the destination", async () => {
    fetchMock.mockImplementation(async () => json(401, unauthorized));
    const router = renderApp("/streams?x=1");

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.state).toEqual({ from: "/streams?x=1" });
    expect(screen.queryByText("Could not verify session")).not.toBeInTheDocument();
  });

  it("stores the intended destination before the full-page sign-in redirect", async () => {
    fetchMock.mockImplementation(async () => json(401, unauthorized));
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const user = userEvent.setup();
    renderApp("/streams/new");

    await user.click(await screen.findByRole("button", { name: "Continue to sign in" }));
    expect(JSON.parse(sessionStorage.getItem("sms_gateway_return_path") ?? "{}").path).toBe(
      "/streams/new",
    );
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("returns to the remembered page after the sign-in round trip lands on /", async () => {
    sessionStorage.setItem(
      "sms_gateway_return_path",
      JSON.stringify({ path: "/streams", expiresAt: Date.now() + 60_000 }),
    );
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/me")) return json(200, me);
      if (url.includes("/v1/streams")) return json(200, { streams: [], limit: 100 });
      throw new Error(`unexpected ${url}`);
    });
    const router = renderApp("/");

    expect(await screen.findByText("No streams yet.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/streams");
    expect(sessionStorage.getItem("sms_gateway_return_path")).toBeNull();
  });

  it("goes straight home when nothing was remembered", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/me")) return json(200, me);
      throw new Error(`unexpected ${url}`);
    });
    const router = renderApp("/");
    expect(await screen.findByRole("heading", { name: "Home" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  });

  it("ends on the login page after Retry when the session expired behind an mfa_required notice", async () => {
    let meCalls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/me")) {
        meCalls += 1;
        return meCalls === 1 ? json(200, me) : json(401, unauthorized);
      }
      if (url.includes("/v1/streams")) {
        return json(401, { code: "mfa_required", title: "MFA", status: 401, retryable: false });
      }
      throw new Error(`unexpected ${url}`);
    });
    const user = userEvent.setup();
    const router = renderApp("/streams");

    await user.click(await screen.findByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/login");
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("clears a stale remembered path when signing in without a destination", async () => {
    sessionStorage.setItem(
      "sms_gateway_return_path",
      JSON.stringify({ path: "/streams", expiresAt: Date.now() + 60_000 }),
    );
    fetchMock.mockImplementation(async () => json(401, unauthorized));
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const user = userEvent.setup();
    renderApp("/login");

    await user.click(await screen.findByRole("button", { name: "Continue to sign in" }));
    expect(sessionStorage.getItem("sms_gateway_return_path")).toBeNull();
  });
});
