import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schemas } from '../../api/client'
import { getWindReturnPeriods } from '../../api/runs'
import { renderWithProviders } from '../../test/renderWithProviders'
import WindHazardTab from './WindHazardTab'

// A pretend backend: each test sets what this call returns.
vi.mock('../../api/runs', () => ({
  getWindReturnPeriods: vi.fn(),
}))

const PERIODS = [10, 25, 50, 100, 200, 500]

const WIND: Schemas['WindReturnPeriods'] = {
  run_id: 'abc123',
  asset_id: null,
  year: null,
  return_periods: PERIODS,
  assets: [
    {
      asset_id: 'A-1',
      wind_grid_id: 65546,
      gusts: PERIODS.map((return_period, index) => ({
        return_period,
        gust_mph: 80 + index * 10.25,
      })),
    },
    {
      asset_id: 'B-2',
      wind_grid_id: 65547,
      gusts: PERIODS.map((return_period) => ({ return_period, gust_mph: 90 })),
    },
  ],
}

beforeEach(() => {
  vi.mocked(getWindReturnPeriods).mockResolvedValue(WIND)
})

describe('WindHazardTab', () => {
  it('loads the baseline gusts for the portfolio', async () => {
    renderWithProviders(
      <WindHazardTab runId="abc123" startYear={2026} endYear={2050} />,
    )

    expect(await screen.findByText('65546')).toBeInTheDocument()
    expect(getWindReturnPeriods).toHaveBeenCalledWith('abc123', {
      year: undefined,
      assetId: undefined,
    })
    expect(screen.getByText('500-year')).toBeInTheDocument()
    expect(screen.getByText('131.3')).toBeInTheDocument()
    expect(screen.getByText(/Baseline values/)).toBeInTheDocument()
  })

  it('shows the error when the gusts are missing', async () => {
    vi.mocked(getWindReturnPeriods).mockRejectedValue(
      new Error('wind return-period results are missing for baseline'),
    )
    renderWithProviders(
      <WindHazardTab
        runId="abc123"
        assetId="A-1"
        startYear={2026}
        endYear={2050}
      />,
    )

    expect(
      await screen.findByText(/results are missing for baseline/),
    ).toBeInTheDocument()
    expect(getWindReturnPeriods).toHaveBeenCalledWith('abc123', {
      year: undefined,
      assetId: 'A-1',
    })
  })
})
