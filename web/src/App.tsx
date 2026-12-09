import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { appRoutes } from "./app-routes";

const router = createBrowserRouter(appRoutes);

export function App() {
  return <RouterProvider router={router} />;
}
