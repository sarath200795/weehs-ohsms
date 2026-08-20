// Minimal ambient types for the Maps JS API.
//
// Deliberately narrow rather than pulling in @types/google.maps: only the surface
// this app actually uses is declared, so an accidental dependency on some other
// corner of the API fails to compile instead of silently working in dev and
// breaking when the library version moves.

interface GoogleLatLngLiteral {
  lat: number
  lng: number
}

interface GoogleMapOptions {
  center: GoogleLatLngLiteral
  zoom: number
  mapTypeControl?: boolean
  streetViewControl?: boolean
  mapId?: string
}

interface GoogleMapsMap {
  setCenter(position: GoogleLatLngLiteral): void
  setZoom(zoom: number): void
  fitBounds(bounds: GoogleLatLngBounds, padding?: number): void
}

interface GoogleLatLngBounds {
  extend(position: GoogleLatLngLiteral): void
}

interface GoogleMarkerOptions {
  position: GoogleLatLngLiteral
  map: GoogleMapsMap
  title?: string
}

interface GoogleMarker {
  addListener(event: string, handler: () => void): void
}

interface GoogleInfoWindow {
  setContent(content: Node | string): void
  open(options: { map: GoogleMapsMap; anchor: GoogleMarker }): void
}

interface GoogleMapsNamespace {
  Map: new (element: HTMLElement, options: GoogleMapOptions) => GoogleMapsMap
  LatLngBounds: new () => GoogleLatLngBounds
  Marker: new (options: GoogleMarkerOptions) => GoogleMarker
  InfoWindow: new () => GoogleInfoWindow
}

interface Window {
  google?: { maps?: GoogleMapsNamespace }
}
