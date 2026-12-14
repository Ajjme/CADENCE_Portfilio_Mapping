// Wind hazard tab: each asset's 3-second gust at the 10- to 500-year return
// periods, at the CONUS404 grid cell it was matched to. The baseline by
// default, or one modeled year's climate-scaled gusts.
import { Alert, Select, Stack, Table, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import type { Schemas } from '../../api/client'
import { getWindReturnPeriods } from '../../api/runs'
import Chart from '../../components/Chart'
import { ASSET_COLORS } from './labels'
import LoadingBlock from '../../components/LoadingBlock'

// The year picker's value for the baseline gusts.
const BASELINE = 'baseline'

type WindHazardTabProps = {
  runId: string
  // Undefined for the whole portfolio.
  assetId?: string
  startYear: number
  endYear: number
}

export default function WindHazardTab({
  runId,
  assetId,
  startYear,
  endYear,
}: WindHazardTabProps) {
  const [period, setPeriod] = useState(BASELINE)
  const year = period === BASELINE ? undefined : Number(period)
  const wind = useQuery({
    queryKey: ['wind', runId, assetId ?? 'portfolio', period],
    queryFn: () => getWindReturnPeriods(runId, { year, assetId }),
  })

  const options = [
    { value: BASELINE, label: 'Baseline' },
    ...Array.from({ length: endYear - startYear + 1 }, (_, index) =>
      String(startYear + index),
    ),
  ]

  return (
    <Stack>
      <Select
        label="Wind year"
        data={options}
        value={period}
        onChange={(value) => value && setPeriod(value)}
        allowDeselect={false}
        maw={160}
      />
      {wind.isPending && <LoadingBlock />}
      {wind.isError && (
        <Alert color="red" title="Wind return periods can't be loaded">
          {wind.error.message}
        </Alert>
      )}
      {wind.data && <WindDetails wind={wind.data} />}
    </Stack>
  )
}

function WindDetails({ wind }: { wind: Schemas['WindReturnPeriods'] }) {
  const data = useMemo(
    () =>
      wind.assets.map((asset, index) => ({
        type: 'scatter' as const,
        mode: 'lines+markers' as const,
        name: asset.asset_id,
        x: asset.gusts.map((gust) => gust.return_period),
        y: asset.gusts.map((gust) => gust.gust_mph),
        line: { color: ASSET_COLORS[index % ASSET_COLORS.length], width: 2 },
        marker: { size: 8 },
        hovertemplate: `${asset.asset_id} · grid ${asset.wind_grid_id}<br>%{x}-year: %{y:.1f} mph<extra></extra>`,
      })),
    [wind],
  )
  const title = `${wind.asset_id ?? 'Portfolio'} · ${wind.year ?? 'Baseline'} wind return periods`
  const layout = useMemo(
    () => ({
      title: { text: title },
      // On a log axis, straight lines between the points are the same
      // log-period interpolation the Streamlit chart draws.
      xaxis: {
        title: { text: 'Return period (years)' },
        type: 'log' as const,
        tickvals: wind.return_periods,
      },
      yaxis: { title: { text: '3-second gust (mph)' } },
      legend: { orientation: 'h' as const, y: -0.2 },
      margin: { t: 80 },
    }),
    [title, wind.return_periods],
  )

  return (
    <Stack>
      <Chart data={data} layout={layout} />
      <Table.ScrollContainer minWidth={600}>
        <Table striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Asset</Table.Th>
              <Table.Th>Grid cell</Table.Th>
              {wind.return_periods.map((years) => (
                <Table.Th key={years} ta="right">
                  {years}-year
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {wind.assets.map((asset) => (
              <Table.Tr key={asset.asset_id}>
                <Table.Td>{asset.asset_id}</Table.Td>
                <Table.Td>{asset.wind_grid_id}</Table.Td>
                {asset.gusts.map((gust) => (
                  <Table.Td key={gust.return_period} ta="right">
                    {gust.gust_mph.toFixed(1)}
                  </Table.Td>
                ))}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      <Text size="sm" c="dimmed">
        3-second gusts in mph at each asset's CONUS404 grid cell.
        {wind.year === null
          ? ' Baseline values, before climate scaling.'
          : ` ${wind.year} values, scaled for that year's climate.`}
      </Text>
    </Stack>
  )
}
