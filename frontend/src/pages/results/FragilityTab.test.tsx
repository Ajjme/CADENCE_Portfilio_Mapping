import { screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '../../api/client'
import { getFragilityCurves } from '../../api/runs'
import { renderWithProviders } from '../../test/renderWithProviders'
import FragilityTab from './FragilityTab'

// A pretend backend: each test sets what this call returns.
vi.mock('../../api/runs', () => ({
  getFragilityCurves: vi.fn(),
}))

const MATERIALS: Record<string, string> = {
  BASELINE_CURRENT: 'OFFICIAL_TILE',
  NEW_ASPHALT: 'OFFICIAL_ASPHALT',
  NEW_METAL: 'OFFICIAL_METAL',
  NEW_TILE: 'OFFICIAL_TILE',
}

function curve(scenario_id: string): Schemas['FragilityCurve'] {
  const baseline = scenario_id === 'BASELINE_CURRENT'
  return {
    asset_id: 'A-1',
    scenario_id,
    scenario_material_id: MATERIALS[scenario_id],
    roof_age_years: baseline ? 35 : 0,
    lookup_roof_age: baseline ? 30 : 1,
    age_capped: baseline,
    installation_event: !baseline,
    burnout_replacement_event: false,
    climate_zone: '2A',
    terrain_id: 3,
    terrain_label: 'Suburban',
    fragility_proxy_id: baseline ? 'MSF1' : 'SERBL',
    source_curve_count: 2,
    points: [
      { wind_speed_mph: 50, building_loss_ratio: 0 },
      { wind_speed_mph: 150, building_loss_ratio: 0.4 },
    ],
  }
}

const CURVES: Schemas['FragilityCurves'] = {
  run_id: 'abc123',
  asset_id: 'A-1',
  year: 2026,
  curve_provenance: 'Saved curve snapshot',
  // Out of order, to check the table sorts them like the other tabs.
  curves: ['NEW_TILE', 'BASELINE_CURRENT', 'NEW_METAL', 'NEW_ASPHALT'].map(
    curve,
  ),
}

beforeEach(() => {
  vi.mocked(getFragilityCurves).mockResolvedValue(CURVES)
})

describe('FragilityTab', () => {
  it("lists how each option's curve was picked for the first year", async () => {
    renderWithProviders(
      <FragilityTab
        runId="abc123"
        assetId="A-1"
        startYear={2026}
        endYear={2050}
      />,
    )

    const table = await screen.findByRole('table')
    expect(getFragilityCurves).toHaveBeenCalledWith('abc123', 2026, 'A-1')
    const rows = within(table).getAllByRole('row')
    const options = rows.map((row) => row.querySelector('th, td')?.textContent)
    expect(options).toEqual([
      'Option',
      'Installed roof',
      'New asphalt',
      'New metal',
      'New tile',
    ])
    expect(within(rows[1]).getByText('30 (capped)')).toBeInTheDocument()
    expect(within(rows[1]).getByText('MSF1')).toBeInTheDocument()
    expect(screen.getByText(/Saved curve snapshot/)).toBeInTheDocument()
  })

  it('adds an asset column for the portfolio', async () => {
    vi.mocked(getFragilityCurves).mockResolvedValue({
      ...CURVES,
      asset_id: null,
    })
    renderWithProviders(
      <FragilityTab runId="abc123" startYear={2026} endYear={2050} />,
    )

    const table = await screen.findByRole('table')
    expect(within(table).getByText('Asset')).toBeInTheDocument()
    expect(within(table).getAllByText('A-1')).toHaveLength(4)
  })
})
