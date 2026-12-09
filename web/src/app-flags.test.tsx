import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRoutes } from "./app-routes";
import { FALLBACK_APP_VERSION, resolveAppVersion } from "./app-version";
import { AppFooter } from "./layout/AppFooter";
import { installFakeApi, makeFakeState, requestedPaths } from "./test/fake-api";
import { makeAiOptout } from "./test/streams-fixtures";

function renderApp(path: string, aiEnabled: boolean) {
  const router = createMemoryRouter(createAppRoutes({ sharingEnabled: false, aiEnabled }), {
    initialEntries: [path],
  });
  render(<RouterProvider router={router} />);
  return router;
}

describe("VITE_AI_ENABLED gate", () => {
  let fetchMock: ReturnType<typeof installFakeApi>;

  beforeEach(() => {
    fetchMock = installFakeApi(makeFakeState({ aiOptouts: [makeAiOptout()] }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows no nav link and registers no route while the flag is off", async () => {
    const router = renderApp("/settings/ai-optouts", false);

    // The unknown path falls through to the home redirect.
    expect(await screen.findByRole("heading", { name: "Home" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    expect(screen.queryByRole("link", { name: "AI opt-outs" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "AI opt-outs" })).not.toBeInTheDocument();
    expect(requestedPaths(fetchMock).filter((p) => p.includes("/v1/ai-optouts"))).toEqual([]);
  });

  it("shows the nav link and serves the route while the flag is on", async () => {
    const router = renderApp("/", true);

    expect(await screen.findByRole("link", { name: "AI opt-outs" })).toHaveAttribute(
      "href",
      "/settings/ai-optouts",
    );
    await router.navigate("/settings/ai-optouts");
    expect(await screen.findByRole("heading", { name: "AI opt-outs" })).toBeInTheDocument();
    expect(requestedPaths(fetchMock)).toContain("GET /v1/ai-optouts");
  });
});

describe("app version", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the build-time version when set and falls back to dev", () => {
    expect(resolveAppVersion("v0.9.9")).toBe("v0.9.9");
    expect(resolveAppVersion("  v1.2.3 ")).toBe("v1.2.3");
    expect(resolveAppVersion(undefined)).toBe(FALLBACK_APP_VERSION);
    expect(resolveAppVersion("   ")).toBe("dev");
  });

  it("renders the version in a footer", () => {
    render(<AppFooter version="v0.9.9" />);
    expect(screen.getByRole("contentinfo")).toHaveTextContent("SMS Gateway v0.9.9");
    expect(screen.getByTestId("app-version")).toHaveTextContent("v0.9.9");
  });

  it("shows the footer in the app layout for signed-in pages", async () => {
    installFakeApi(makeFakeState());
    renderApp("/", false);
    expect(await screen.findByRole("contentinfo")).toHaveTextContent(/SMS Gateway \S+/);
  });
});
