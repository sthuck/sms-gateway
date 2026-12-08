/** Build GET /v1/devices query path. */
export function devicesListPath(opts: { limit: number; cursor?: string | undefined }): string {
  const params = new URLSearchParams();
  params.set("limit", String(opts.limit));
  if (opts.cursor) {
    params.set("cursor", opts.cursor);
  }
  return `/v1/devices?${params.toString()}`;
}
