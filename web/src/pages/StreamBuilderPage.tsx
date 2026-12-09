import { useLoaderData } from "react-router-dom";
import { StreamBuilderForm } from "../streams/components/StreamBuilderForm";
import type { StreamBuilderData } from "../streams/loaders";

export function StreamBuilderPage() {
  const { stream, devices, initialPreview, activeShareCount } =
    useLoaderData() as StreamBuilderData;
  return (
    <main className="page builder-page">
      <h1>{stream ? `Edit ${stream.name}` : "New stream"}</h1>
      <StreamBuilderForm
        key={stream?.id ?? "new"}
        stream={stream}
        devices={devices}
        initialPreview={initialPreview}
        activeShareCount={activeShareCount}
      />
    </main>
  );
}
