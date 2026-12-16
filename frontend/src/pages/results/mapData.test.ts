import { describe, expect, it } from 'vitest'
import {
  GAIN_COLOR,
  LOSS_COLOR,
  MISSING_COLOR,
  ZERO_COLOR,
  colorDomain,
  combinedValue,
  groupBySpot,
  mapLayer,
  mixColors,
  regionCenter,
  replacementMix,
  valueColor,
  type OpportunityMap,
} from './mapData'

const ASSETS: OpportunityMap['assets'] = [
  {
    asset_id: 'A-1',
    latitude: 36,
    longitude: -78.9,
    zip_code: '27701',
    scenario_id: 'NEW_METAL',
    value: 1000,
    cumulative_avoided_damage_usd: 10,
    net_present_value_usd: 1000,
  },
  {
    asset_id: 'B-2',
    latitude: 25.5,
    longitude: -80.5,
    zip_code: '33030',
    scenario_id: 'Unavailable',
    value: null,
    cumulative_avoided_damage_usd: null,
    net_present_value_usd: null,
  },
]

function opportunityMap(
  overrides: Partial<OpportunityMap> = {},
): OpportunityMap {
  return {
    run_id: 'abc123',
    metric: 'net_present_value_usd',
    label: 'Final NPV',
    scenario: 'BEST',
    region: 'asset',
    average: false,
    assets: ASSETS,
    regions: [],
    unassigned_count: 0,
    boundaries: null,
    ...overrides,
  }
}

describe('colors', () => {
  it('centers the scale on zero, the same distance both ways', () => {
    expect(colorDomain([-300, 120, null])).toBe(300)
    expect(colorDomain([0, null])).toBe(1)
    expect(valueColor(-300, 300)).toBe(LOSS_COLOR)
    expect(valueColor(0, 300)).toBe(ZERO_COLOR)
    expect(valueColor(300, 300)).toBe(GAIN_COLOR)
    expect(valueColor(900, 300)).toBe(GAIN_COLOR)
    expect(valueColor(null, 300)).toBe(MISSING_COLOR)
  })

  it('mixes two colors channel by channel', () => {
    expect(mixColors('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixColors('#102030', '#102030', 0.3)).toBe('#102030')
  })
})

describe('mapLayer', () => {
  it('draws one dot per asset, gray when its value is missing', () => {
    const layer = mapLayer(opportunityMap())

    expect(layer.kind).toBe('points')
    expect(layer.features.features.map((f) => f.properties)).toEqual([
      { key: 'A-1', color: GAIN_COLOR, count: 1 },
      { key: 'B-2', color: MISSING_COLOR, count: 1 },
    ])
    expect(layer.details['A-1']).toEqual({
      title: 'A-1',
      lines: ['Replacement: New metal', 'Avoided damage: $10', 'NPV: $1,000'],
    })
    expect(layer.details['B-2'].lines[2]).toBe('NPV: Unavailable')
    expect(layer.bounds).toEqual([-80.5, 25.5, -78.9, 36])
    expect(layer.domain).toBe(1000)
    expect(layer.centers.features).toEqual([])
  })

  it('draws one shape per region, colored by its value', () => {
    const layer = mapLayer(
      opportunityMap({
        region: 'zip',
        regions: [
          {
            region_id: '27701',
            value: -50,
            asset_count: 2,
            missing_count: 0,
            replacement_mix: 'NEW_METAL: 1, NEW_TILE: 1',
          },
        ],
        boundaries: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { region_id: '27701' },
              geometry: {
                type: 'Polygon',
                coordinates: [
                  [
                    [-79, 35.9],
                    [-78.8, 35.9],
                    [-78.8, 36.1],
                    [-79, 35.9],
                  ],
                ],
              },
            },
          ],
        },
      }),
    )

    expect(layer.kind).toBe('regions')
    expect(layer.features.features[0].properties).toEqual({
      key: '27701',
      color: LOSS_COLOR,
    })
    expect(layer.details['27701']).toEqual({
      title: 'ZIP 27701',
      lines: [
        'Final NPV: -$50',
        'Assets: 2',
        'Missing: 0',
        'Replacements: New metal: 1, New tile: 1',
      ],
    })
    expect(layer.bounds).toEqual([-79, 35.9, -78.8, 36.1])
    // A dot at the middle of the ZIP, so it shows when zoomed out.
    expect(layer.centers.features).toHaveLength(1)
    const [center] = layer.centers.features
    expect(center.properties).toEqual({ key: '27701', color: LOSS_COLOR })
    // the triangle's centroid, inside it
    expect(center.geometry.coordinates[0]).toBeCloseTo(-78.8667, 3)
    expect(center.geometry.coordinates[1]).toBeCloseTo(35.9667, 3)
  })

  it('shares one dot between assets at the same spot', () => {
    const neighbor = { ...ASSETS[0], asset_id: 'A-3', value: -400 }
    const layer = mapLayer(
      opportunityMap({ assets: [ASSETS[0], neighbor, ASSETS[1]] }),
    )

    const [shared, alone] = layer.features.features
    expect(shared.properties.key).toBe('A-1|A-3')
    expect(shared.properties.count).toBe(2)
    // Colored by the combined value: 1,000 - 400 = 600, the most on the map.
    expect(shared.properties.color).toBe(GAIN_COLOR)
    expect(alone.properties.key).toBe('B-2')
    expect(layer.details['A-1|A-3']).toEqual({
      title: '2 assets at this spot',
      lines: [
        'A-1: New metal, $1,000',
        'A-3: New metal, -$400',
        'Combined Final NPV: $600',
      ],
    })
  })

  it('leaves a shared dot gray when any of its assets is missing a value', () => {
    expect(combinedValue([ASSETS[0], ASSETS[1]])).toBeNull()
    expect(groupBySpot([ASSETS[0], ASSETS[1], ASSETS[0]])).toHaveLength(2)
  })

  it('has nothing to fit when there are no regions', () => {
    const layer = mapLayer(
      opportunityMap({
        region: 'state',
        boundaries: { type: 'FeatureCollection', features: [] },
      }),
    )
    expect(layer.features.features).toEqual([])
    expect(layer.bounds).toBeNull()
  })
})

it('names the replacements in a region mix', () => {
  expect(replacementMix('NEW_ASPHALT: 2, Unavailable: 1')).toBe(
    'New asphalt: 2, Unavailable: 1',
  )
})

describe('regionCenter', () => {
  // A Panhandle along the top and a peninsula down the east side, like
  // Florida. The middle of its bounding box (-83.8, 28) is outside it.
  const florida: GeoJSON.Polygon = {
    type: 'Polygon',
    coordinates: [
      [
        [-87.6, 30],
        [-82, 30],
        [-82, 25],
        [-80, 25],
        [-80, 31],
        [-87.6, 31],
        [-87.6, 30],
      ],
    ],
  }

  it('puts the dot inside a shape whose box middle is outside it', () => {
    const [longitude, latitude] = regionCenter(florida)!
    // the shape's centroid (-82.2, 28.8) is also outside, west of the
    // peninsula, so the dot goes in the middle of the peninsula at that latitude
    expect(longitude).toBeCloseTo(-81)
    expect(latitude).toBeCloseTo(28.8, 1)
  })

  it('uses the centroid when it is inside', () => {
    const square: GeoJSON.Polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [-80, 30],
          [-78, 30],
          [-78, 32],
          [-80, 32],
          [-80, 30],
        ],
      ],
    }
    const [longitude, latitude] = regionCenter(square)!
    expect(longitude).toBeCloseTo(-79)
    expect(latitude).toBeCloseTo(31)
  })

  it('uses the largest piece of a region in several pieces', () => {
    const islands: GeoJSON.MultiPolygon = {
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [-70, 40],
            [-69.9, 40],
            [-69.9, 40.1],
            [-70, 40.1],
            [-70, 40],
          ],
        ],
        [
          [
            [-80, 30],
            [-78, 30],
            [-78, 32],
            [-80, 32],
            [-80, 30],
          ],
        ],
      ],
    }
    const [longitude, latitude] = regionCenter(islands)!
    expect(longitude).toBeCloseTo(-79)
    expect(latitude).toBeCloseTo(31)
  })
})
