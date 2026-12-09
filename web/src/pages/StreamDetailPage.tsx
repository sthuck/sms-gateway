import { useLoaderData } from "react-router-dom";
import { OwnedStreamView } from "../streams/components/OwnedStreamView";
import { SharedStreamView } from "../streams/components/SharedStreamView";
import type { StreamDetailData } from "../streams/loaders";

export function StreamDetailPage() {
  const data = useLoaderData() as StreamDetailData;
  return data.shared ? (
    <SharedStreamView stream={data.stream} messages={data.messages} />
  ) : (
    <OwnedStreamView data={data} />
  );
}
