import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '../../api/client'
import { getOpportunityMap } from '../../api/runs'
import { getWindMapLegend, type WindMapLegend } from '../../api/windMap'
import { renderWithProviders } from '../../test/renderWithProviders'
import MapTab from './MapTab'

// A pretend backend and R2: each test sets what these calls return.
vi.mock('../../api/runs', () => ({ getOpportunityMap: vi.fn() }))
vi.mock('../../api/windMap', () => ({
  getWindMapLegend: vi.fn(),
  windImageUrl: (file: string) => `https://r2.test/${file}`,
}))

const BY_ASSET: Schemas['OpportunityMap'] = {
  run_id: 'abc123',
  metric: 'net_present_value_usd',
  label: 'Final NPV',
  scenario: 'BEST',
  region: 'asset',
  average: false,
  assets: [
    {
      asset_id: 'durham_asphalt_5',
      latitude: 35.99,
      longitude: -78.8986,
      zip_code: '27701',
      scenario_id: 'NEW_METAL',
      value: 1277,
      cumulative_avoided_damage_usd: 10.6,
      net_present_value_usd: 1277,
    },
    {
      asset_id: 'homestead_metal_15',
      latitude: 25.469,
      longitude: -80.49,
      zip_code: '33030',
      scenario_id: 'Unavailable',
      value: null,
    },
  ],
  regions: [],
  unassigned_count: 0,
  boundaries: null,
}

const BY_STATE: Schemas['OpportunityMap'] = {
  ...BY_ASSET,
  region: 'state',
  regions: [
    {
      region_id: 'NC',
      value: -1872.6,
      asset_count: 2,
      missing_count: 0,
      replacement_mix: 'NEW_METAL: 2',
    },
  ],
  unassigned_count: 1,
  boundaries: { type: 'FeatureCollection', features: [] },
}

const LEGEND: WindMapLegend = {
  layer: 'wind_gusts',
  units: 'mph, 3-second gust',
  coordinates: [
    [-138.7, 57.3],
    [-57.1, 57.3],
    [-57.1, 17.6],
    [-138.7, 17.6],
  ],
  width: 4096,
  height: 2629,
  images: {
    '100': {
      file: 'wind_gusts_rp100.png',
      bands: [
        { low_mph: 25, high_mph: 30, color: '#fff3b0' },
        { low_mph: 30, high_mph: 35, color: '#5e0b4e' },
      ],
    },
    '10': {
      file: 'wind_gusts_rp10.png',
      bands: [{ low_mph: 20, high_mph: 25, color: '#fff3b0' }],
    },
  },
  source: 'wind_return_periods.parquet',
  updated_at: '2026-12-07T20:58:01Z',
}

beforeEach(() => {
  vi.mocked(getOpportunityMap).mockResolvedValue(BY_ASSET)
  vi.mocked(getWindMapLegend).mockResolvedValue(LEGEND)
})

describe('MapTab', () => {
  it("shows each asset's best replacement", async () => {
    renderWithProviders(<MapTab runId="abc123" />)

    expect(await screen.findByText('durham_asphalt_5')).toBeInTheDocument()
    expect(getOpportunityMap).toHaveBeenCalledWith('abc123', {
      metric: 'net_present_value_usd',
      scenario: 'BEST',
      region: 'asset',
      average: false,
    })
    expect(screen.getByRole('cell', { name: 'New metal' })).toBeInTheDocument()
    expect(screen.getAllByText('$1,277').length).toBeGreaterThan(0)
    // The missing value shows as unavailable, not $0.
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0)
    expect(screen.getByText('-$1,277')).toBeInTheDocument()
  })

  it('groups by state and warns about assets with no state', async () => {
    vi.mocked(getOpportunityMap).mockImplementation(async (_runId, options) =>
      options?.region === 'state' ? BY_STATE : BY_ASSET,
    )
    renderWithProviders(<MapTab runId="abc123" />)
    await screen.findByText('durham_asphalt_5')

    await userEvent.click(screen.getByText('State'))

    expect(await screen.findByText('NC')).toBeInTheDocument()
    expect(getOpportunityMap).toHaveBeenLastCalledWith('abc123', {
      metric: 'net_present_value_usd',
      scenario: 'BEST',
      region: 'state',
      average: false,
    })
    expect(screen.getByText('New metal: 2')).toBeInTheDocument()
    expect(screen.getByText(/1 asset has no State ID/)).toBeInTheDocument()
  })

  it('lists the wind layers in order and shows the legend for the one picked', async () => {
    renderWithProviders(<MapTab runId="abc123" />)
    await screen.findByText('durham_asphalt_5')

    const picker = screen.getByRole('combobox', {
      name: 'Wind hazard layer',
    })
    await waitFor(() => expect(picker).toBeEnabled())
    await userEvent.click(picker)
    // The picker's own list. Its dropdown is still fading in, so the options
    // count as hidden for a moment - hidden: true finds them anyway.
    const list = within(
      document.getElementById(picker.getAttribute('aria-controls') ?? '')!,
    )
    const options = list
      .getAllByRole('option', { hidden: true })
      .map((option) => option.textContent)
    expect(options).toEqual(['Off', '10-year gusts', '100-year gusts'])

    fireEvent.click(
      list.getByRole('option', { name: '100-year gusts', hidden: true }),
    )

    expect(
      await screen.findByText(/100-year 3-second gust/),
    ).toBeInTheDocument()
    expect(screen.getByText('25 or less')).toBeInTheDocument()
    expect(screen.getByText('35+')).toBeInTheDocument()
  })

  it('still shows the map when the wind layer is missing', async () => {
    vi.mocked(getWindMapLegend).mockRejectedValue(new Error('not on R2'))
    renderWithProviders(<MapTab runId="abc123" />)

    expect(await screen.findByText('durham_asphalt_5')).toBeInTheDocument()
    expect(
      await screen.findByText(/wind hazard layer is unavailable: not on R2/),
    ).toBeInTheDocument()
  })
})
