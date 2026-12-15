import type { GeoClient } from "./client.js";
import type { LatLng } from "./gen/geo/v1/common_pb.js";
import type { IpLocation } from "./gen/geo/v1/ip_pb.js";

const cache = new WeakMap<GeoClient, Promise<IpLocation | undefined>>();

/**
 * approximateLocation is the caller's own location from their IP (city level
 * at best), looked up once per client and shared by every caller. It
 * resolves undefined, never rejects, when Geo can't place the address or the
 * call fails, so it can feed autocomplete's `bias` without error handling.
 * Use client.ipMe() directly to see why a lookup failed.
 */
export function approximateLocation(client: GeoClient, opts?: { language?: string }): Promise<IpLocation | undefined> {
  let p = cache.get(client);
  if (!p) {
    p = client.ipMe(opts).then(
      (res) => (res.location?.found ? res.location : undefined),
      () => {
        // Don't cache a failure: the next call may succeed.
        cache.delete(client);
        return undefined;
      },
    );
    cache.set(client, p);
  }
  return p;
}

/** approximatePosition is approximateLocation's position, for an autocomplete bias. */
export async function approximatePosition(client: GeoClient): Promise<LatLng | undefined> {
  return (await approximateLocation(client))?.position;
}
