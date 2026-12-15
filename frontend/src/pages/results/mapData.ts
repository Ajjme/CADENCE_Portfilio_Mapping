// Turning the backend's opportunity map into what the map draws: one colored
// dot per asset, or one colored shape per region, each with the details its
// tooltip shows. Colors match the Streamlit map (render_results_map in
// ui/results_map.py): red for losses, teal for gains, centered on zero.
import type {
  Feature,
  FeatureCollection,
  Geometry,
  Point,
  Position,
} from 'geojson'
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

// Each dot or shape's key (for looking up its details), its color, and for
// dots, how many assets share it.
export type MapFeatureProps = { key: string; color: string; count?: number }

// What the map draws.
export type MapLayer = {
  kind: 'points' | 'regions'
  features: FeatureCollection<Geometry, MapFeatureProps>
  // For regions, a dot at the middle of each one, so small ZIPs still show
  // when the map is zoomed out. Empty for assets.
  centers: FeatureCollection<Point, MapFeatureProps>
  details: Record<string, MapDetails>
  // The color scale runs from -domain to +domain, for the legend.
  domain: number
  // West, south, east, north, to fit the map around everything drawn.
  bounds: [number, number, number, number] | null
}

type MapAsset = OpportunityMap['assets'][number]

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
    // Assets at exactly the same spot share one dot, colored by their combined
    // value, so none hides under another.
    const spots = groupBySpot(map.assets)
    const domain = colorDomain(spots.map(combinedValue))
    const features: Feature<Geometry, MapFeatureProps>[] = spots.map(
      (assets) => ({
        type: 'Feature' as const,
        geometry: {
          type: 'Point' as const,
          coordinates: [assets[0].longitude, assets[0].latitude],
        },
        properties: {
          key: spotKey(assets),
          color: valueColor(combinedValue(assets), domain),
          count: assets.length,
        },
      }),
    )
    const details = Object.fromEntries(
      spots.map((assets) => [spotKey(assets), spotDetails(assets, map.label)]),
    )
    return {
      kind: 'points',
      features: { type: 'FeatureCollection', features },
      centers: { type: 'FeatureCollection', features: [] },
      details,
      domain,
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
  // The middle of each region's outline, for its dot.
  const centers: Feature<Point, MapFeatureProps>[] = features.flatMap(
    (feature) => {
      const box = boundsOf(positions(feature.geometry))
      return box
        ? [
            {
              type: 'Feature' as const,
              geometry: {
                type: 'Point' as const,
                coordinates: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
              },
              properties: feature.properties,
            },
          ]
        : []
    },
  )
  return {
    kind: 'regions',
    features: { type: 'FeatureCollection', features },
    centers: { type: 'FeatureCollection', features: centers },
    details,
    domain,
    bounds: boundsOf(
      features.flatMap((feature) => positions(feature.geometry)),
    ),
  }
}

// Assets grouped by their exact coordinates, in the order they first appear.
export function groupBySpot(assets: MapAsset[]): MapAsset[][] {
  const spots = new Map<string, MapAsset[]>()
  for (const asset of assets) {
    const key = `${asset.longitude},${asset.latitude}`
    spots.set(key, [...(spots.get(key) ?? []), asset])
  }
  return [...spots.values()]
}

// The assets' values added up, or null when any is missing, the same rule as
// a region's total.
export function combinedValue(assets: MapAsset[]) {
  let total = 0
  for (const asset of assets) {
    if (asset.value === null || asset.value === undefined) return null
    total += asset.value
  }
  return total
}

function spotKey(assets: MapAsset[]) {
  return assets.map((asset) => asset.asset_id).join('|')
}

function replacementName(asset: MapAsset) {
  return asset.scenario_id
    ? scenarioLabel(asset.scenario_id, false)
    : 'Unavailable'
}

// One asset's tooltip, or for a shared spot, a line per asset and the total.
function spotDetails(assets: MapAsset[], label: string): MapDetails {
  if (assets.length === 1) {
    const [asset] = assets
    return {
      title: asset.asset_id,
      lines: [
        `Replacement: ${replacementName(asset)}`,
        `Avoided damage: ${formatUsd(asset.cumulative_avoided_damage_usd)}`,
        `NPV: ${formatUsd(asset.net_present_value_usd)}`,
      ],
    }
  }
  return {
    title: `${assets.length} assets at this spot`,
    lines: [
      ...assets.map(
        (asset) =>
          `${asset.asset_id}: ${replacementName(asset)}, ${formatUsd(asset.value)}`,
      ),
      `Combined ${label}: ${formatUsd(combinedValue(assets))}`,
    ],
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
