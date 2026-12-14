// Turning the backend's opportunity map into what the map draws: one colored
// dot per asset, or one colored shape per region, each with the details its
// tooltip shows. Colors match the Streamlit map (render_results_map in
// ui/results_map.py): red for losses, teal for gains, centered on zero.
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import type { Schemas } from '../../api/client'
import { formatUsd, scenarioLabel } from './labels'

export type OpportunityMap = Schemas['OpportunityMap']
export type MapRegion = OpportunityMap['region']

// CIRCAD's logo red for losses and a deep teal for gains.
export const LOSS_COLOR = '#b42f42'
export const ZERO_COLOR = '#f1f2ef'
export const GAIN_COLOR = '#1f7f75'
// For assets and regions without a value.
export const MISSING_COLOR = '#80858c'

export const REGION_NAMES: Record<Exclude<MapRegion, 'asset'>, string> = {
  zip: 'ZIP',
  county: 'County',
  state: 'State',
}

// What the tooltip shows for one dot or shape: a bold first line, then details.
export type MapDetails = { title: string; lines: string[] }

// What the map draws. Each feature's properties hold its key (for looking up
// its details) and its color.
export type MapLayer = {
  kind: 'points' | 'regions'
  features: FeatureCollection<Geometry, { key: string; color: string }>
  details: Record<string, MapDetails>
  // West, south, east, north, to fit the map around everything drawn.
  bounds: [number, number, number, number] | null
}

// The largest distance from zero among the values, so the color scale is the
// same on both sides of zero. At least 1, so an all-zero map still has a scale.
export function colorDomain(values: (number | null | undefined)[]) {
  let largest = 0
  for (const value of values) {
    if (value !== null && value !== undefined && Number.isFinite(value)) {
      largest = Math.max(largest, Math.abs(value))
    }
  }
  return Math.max(largest, 1)
}

// The color for a value on a scale from -domain (red) through 0 (off-white)
// to +domain (teal). Gray when the value is missing.
export function valueColor(value: number | null | undefined, domain: number) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return MISSING_COLOR
  }
  const share = Math.max(-1, Math.min(1, value / domain))
  return share < 0
    ? mixColors(ZERO_COLOR, LOSS_COLOR, -share)
    : mixColors(ZERO_COLOR, GAIN_COLOR, share)
}

// A color between two hex colors, share 0 = from and 1 = to.
export function mixColors(from: string, to: string, share: number) {
  const start = hexToRgb(from)
  const end = hexToRgb(to)
  return (
    '#' +
    start
      .map((channel, index) =>
        Math.round(channel + (end[index] - channel) * share)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

function hexToRgb(color: string) {
  return [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16))
}

// "NEW_METAL: 3, NEW_TILE: 1" as "New metal: 3, New tile: 1".
export function replacementMix(mix: string) {
  return mix.replace(/[A-Z_]+(?=:)/g, (scenarioId) =>
    scenarioLabel(scenarioId, false),
  )
}

// Everything the map draws for one backend reply.
export function mapLayer(map: OpportunityMap): MapLayer {
  if (map.region === 'asset') {
    const domain = colorDomain(map.assets.map((asset) => asset.value))
    const features: Feature<Geometry, { key: string; color: string }>[] =
      map.assets.map((asset) => ({
        type: 'Feature' as const,
        geometry: {
          type: 'Point' as const,
          coordinates: [asset.longitude, asset.latitude],
        },
        properties: {
          key: asset.asset_id,
          color: valueColor(asset.value, domain),
        },
      }))
    const details = Object.fromEntries(
      map.assets.map((asset) => [
        asset.asset_id,
        {
          title: asset.asset_id,
          lines: [
            `Replacement: ${asset.scenario_id ? scenarioLabel(asset.scenario_id, false) : 'Unavailable'}`,
            `Avoided damage: ${formatUsd(asset.cumulative_avoided_damage_usd)}`,
            `NPV: ${formatUsd(asset.net_present_value_usd)}`,
          ],
        },
      ]),
    )
    return {
      kind: 'points',
      features: { type: 'FeatureCollection', features },
      details,
      bounds: boundsOf(
        map.assets.map((asset) => [asset.longitude, asset.latitude]),
      ),
    }
  }

  const name = REGION_NAMES[map.region]
  const regions = new Map(
    map.regions.map((region) => [region.region_id, region]),
  )
  const domain = colorDomain(map.regions.map((region) => region.value))
  const shapes = (map.boundaries ?? {
    type: 'FeatureCollection',
    features: [],
  }) as unknown as FeatureCollection<Geometry, { region_id: string }>
  const features = shapes.features.map((shape) => {
    const id = shape.properties.region_id
    return {
      type: 'Feature' as const,
      geometry: shape.geometry,
      properties: {
        key: id,
        color: valueColor(regions.get(id)?.value, domain),
      },
    }
  })
  const details = Object.fromEntries(
    map.regions.map((region) => [
      region.region_id,
      {
        title: `${name} ${region.region_id}`,
        lines: [
          `${map.label}: ${formatUsd(region.value)}`,
          `Assets: ${region.asset_count.toLocaleString('en-US')}`,
          `Missing: ${region.missing_count.toLocaleString('en-US')}`,
          `Replacements: ${replacementMix(region.replacement_mix)}`,
        ],
      },
    ]),
  )
  return {
    kind: 'regions',
    features: { type: 'FeatureCollection', features },
    details,
    bounds: boundsOf(
      features.flatMap((feature) => positions(feature.geometry)),
    ),
  }
}

// Every point in a geometry, at any depth.
function positions(geometry: Geometry): Position[] {
  switch (geometry.type) {
    case 'Point':
      return [geometry.coordinates]
    case 'MultiPoint':
    case 'LineString':
      return geometry.coordinates
    case 'MultiLineString':
    case 'Polygon':
      return geometry.coordinates.flat()
    case 'MultiPolygon':
      return geometry.coordinates.flat(2)
    case 'GeometryCollection':
      return geometry.geometries.flatMap(positions)
  }
}

function boundsOf(points: Position[]): MapLayer['bounds'] {
  if (points.length === 0) return null
  // A loop, since a state's outline can have more points than Math.min(...) takes.
  const bounds: [number, number, number, number] = [
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
  ]
  for (const [longitude, latitude] of points) {
    bounds[0] = Math.min(bounds[0], longitude)
    bounds[1] = Math.min(bounds[1], latitude)
    bounds[2] = Math.max(bounds[2], longitude)
    bounds[3] = Math.max(bounds[3], latitude)
  }
  return bounds
}
