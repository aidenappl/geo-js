// First: installs a TextDecoder on runtimes without one (Hermes) before
// anything below evaluates the generated descriptors. Keep it the first import.
import "./polyfill.js";

export {
  createGeoClient,
  DEFAULT_BASE_URL,
  KEY_HEADER,
  APP_ID_HEADER,
  type GeoClient,
  type GeoClientOptions,
  type CallOptions,
  type ForwardInput,
  type AutocompleteInput,
} from "./client.js";
export {
  createAutocomplete,
  newSessionId,
  type Autocomplete,
  type AutocompleteOptions,
  type LatLngInput,
} from "./autocomplete.js";
export { approximateLocation, approximatePosition } from "./ip.js";
export {
  GeoError,
  GeoRateLimitError,
  GeoQuotaError,
  GeoAuthError,
  GeoInvalidQueryError,
  toGeoError,
  isAbort,
  geoErrorInfo,
  GEO_ERROR_DOMAIN,
  type GeoErrorReason,
  type GeoAuthReason,
  type ErrorInfo,
} from "./errors.js";
export type {
  Place,
  LatLng,
  AddressComponents,
  BoundingBox,
  LookupInfo,
} from "./gen/geo/v1/common_pb.js";
export { MatchLevel, Source, ServedFrom } from "./gen/geo/v1/common_pb.js";
export type { ForwardResponse, AutocompleteResponse } from "./gen/geo/v1/geocode_pb.js";
export type { IpLocation, Asn, LookupMeResponse } from "./gen/geo/v1/ip_pb.js";
