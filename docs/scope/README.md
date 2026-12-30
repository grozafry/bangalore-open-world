# Scope polygon (draft)

File: `data/source/scope/indiranagar_domlur_scope.geojson`

## Status: draft, not approved

- The `scope` feature is the OSM extraction bounding box (lat 12.952 to 12.987, lon 77.626 to 77.652). It is not a product decision.
- The named subzones (spec 4.2) are rough draft polygons. Their coordinates are approximate and were drawn from OSM anchors, except where the feature has `"geometry": null`.
- The 100 Feet Road north, central and south splits are our own division of the road's length, not OSM data.
- `eighty_feet_road_*` and `airport_road_approach` have no geometry yet because no anchor was supplied.
- Connector-road zones are not created yet; they need the OSM road extraction first.

## Before full extraction

1. Review the boundary visually on a map against the OSM extract.
2. The product owner approves the boundary (spec 4.2 says this is a product decision).
3. Replace each draft polygon with a reviewed one, and set its `status` to `approved`.
4. Only then run full map extraction. Until then, extraction is limited to the visual benchmark cell (spec 4.3).

Every registry entry (`data/curated/locations/location_registry.yaml`) stays `pending_polygon_review` until its location is checked against the approved boundary.
