import { Outlet } from "react-router-dom";
import { AuthProvider } from "../auth/AuthContext";

export function Root() {
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}

export function RootFallback() {
  return (
    <main className="page">
      <p>Loading…</p>
    </main>
  );
}
