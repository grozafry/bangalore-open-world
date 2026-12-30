// Shape of data/generated/transit/transit.json (tools/osm-import/transit.mjs), served at /transit/transit.json.
export type XZ = [number, number];

export interface MetroStation {
  id: string; osmId: number; name: string; nameKn?: string; code?: string;
  x: number; z: number; platformLength: number;
  entrances: { ref?: string; name?: string; x: number; z: number; lift: boolean }[];
}

export interface FootbridgeData {
  id: string; osmId: number; points: XZ[]; length: number;
  covered: boolean; surface: string | null; lit: boolean;
  /** Deck ends with the direction a mapped flight of steps leaves in (unit xz). */
  ends: { x: number; z: number; stairs: XZ; stepsWay?: number }[];
}

export interface BusStopData {
  id: string; osmId: number; name: string | null; nameKn: string | null;
  x: number; z: number; shelter: boolean; bench: boolean; routes: string[];
}

export interface BusRouteData { id: string; osmId: number; ref: string | null; from: string | null; to: string | null; ways: number[] }

export interface TransitData {
  metro: { layer: number; tracks: XZ[][]; stations: MetroStation[]; stationBuildings: string[] };
  footbridges: FootbridgeData[];
  busStops: BusStopData[];
  busRoutes: BusRouteData[];
  counts: Record<string, number>;
}
