// Roof fragility tab: the HAZUS curve each option used in one year, as modeled
// building loss against wind speed. One asset's curves are colored by option.
// For the portfolio, each asset gets a color and each option a line style.
import { Alert, Select, Stack, Table, Text } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import type { Schemas } from '../../api/client'
import { getFragilityCurves } from '../../api/runs'
import Chart from '../../components/Chart'
import {
  ASSET_COLORS,
  MATERIAL_NAMES,
  SCENARIOS,
  SCENARIO_COLORS,
  scenarioLabel,
} from './labels'
import LoadingBlock from '../../components/LoadingBlock'

const DASHES = ['solid', 'dash', 'dot', 'dashdot'] as const

type FragilityTabProps = {
  runId: string
  // Undefined for the whole portfolio.
  assetId?: string
  startYear: number
  endYear: number
}

export default function FragilityTab({
  runId,
  assetId,
  startYear,
  endYear,
}: FragilityTabProps) {
  const [year, setYear] = useState(startYear)
  const fragility = useQuery({
    queryKey: ['fragility', runId, assetId ?? 'portfolio', year],
    queryFn: () => getFragilityCurves(runId, year, assetId),
  })

  const years = Array.from({ length: endYear - startYear + 1 }, (_, index) =>
    String(startYear + index),
  )

  return (
    <Stack>
      <Select
        label="Fragility year"
        data={years}
        value={String(year)}
        onChange={(value) => value && setYear(Number(value))}
        allowDeselect={false}
        maw={160}
      />
      {fragility.isPending && <LoadingBlock />}
      {fragility.isError && (
        <Alert color="red" title="Roof fragility curves can't be loaded">
          {fragility.error.message}
        </Alert>
      )}
      {fragility.data && <CurveDetails fragility={fragility.data} />}
    </Stack>
  )
}

function CurveDetails({
  fragility,
}: {
  fragility: Schemas['FragilityCurves']
}) {
  const portfolio = fragility.asset_id === null
  const curves = useMemo(
    () =>
      [...fragility.curves].sort(
        (a, b) =>
          a.asset_id.localeCompare(b.asset_id) ||
          SCENARIOS.indexOf(a.scenario_id as (typeof SCENARIOS)[number]) -
            SCENARIOS.indexOf(b.scenario_id as (typeof SCENARIOS)[number]),
      ),
    [fragility],
  )
  const data = useMemo(() => {
    const assets = [...new Set(curves.map((curve) => curve.asset_id))]
    return curves.map((curve) => {
      const label = scenarioLabel(curve.scenario_id, false)
      const scenarioIndex = SCENARIOS.indexOf(
        curve.scenario_id as (typeof SCENARIOS)[number],
      )
      const color = portfolio
        ? ASSET_COLORS[assets.indexOf(curve.asset_id) % ASSET_COLORS.length]
        : SCENARIO_COLORS[curve.scenario_id]
      return {
        type: 'scatter' as const,
        mode: 'lines+markers' as const,
        name: portfolio ? `${curve.asset_id} · ${label}` : label,
        x: curve.points.map((point) => point.wind_speed_mph),
        y: curve.points.map((point) => point.building_loss_ratio),
        line: {
          color,
          width: 2,
          dash: portfolio ? DASHES[Math.max(scenarioIndex, 0)] : 'solid',
        },
        marker: { size: 4 },
        hovertemplate:
          `${curve.asset_id} · ${label}<br>` +
          `Roof age ${curve.roof_age_years} · ${curve.terrain_label} terrain<br>` +
          '%{x:.0f} mph: %{y:.1%} building loss<extra></extra>',
      }
    })
  }, [curves, portfolio])
  const title = `${fragility.asset_id ?? 'Portfolio'} · ${fragility.year} roof fragility curves`
  const layout = useMemo(
    () => ({
      title: { text: title },
      xaxis: { title: { text: 'Wind speed (mph)' } },
      yaxis: {
        title: { text: 'Modeled building loss' },
        range: [0, 1],
        tickformat: '.0%',
      },
      // 24 curves for the portfolio don't fit under the chart, so list them
      // down the right side instead.
      legend: portfolio
        ? { orientation: 'v' as const, x: 1.02, y: 1 }
        : { orientation: 'h' as const, y: -0.2 },
      margin: { t: 80 },
    }),
    [title, portfolio],
  )

  return (
    <Stack>
      <Chart data={data} layout={layout} height={500} />
      <Table.ScrollContainer minWidth={700}>
        <Table striped>
          <Table.Thead>
            <Table.Tr>
              {portfolio && <Table.Th>Asset</Table.Th>}
              <Table.Th>Option</Table.Th>
              <Table.Th>Active roof</Table.Th>
              <Table.Th ta="right">Roof age</Table.Th>
              <Table.Th ta="right">Lookup age</Table.Th>
              <Table.Th>Terrain</Table.Th>
              <Table.Th>Climate zone</Table.Th>
              <Table.Th>HAZUS type</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {curves.map((curve) => (
              <Table.Tr key={`${curve.asset_id}-${curve.scenario_id}`}>
                {portfolio && <Table.Td>{curve.asset_id}</Table.Td>}
                <Table.Td>{scenarioLabel(curve.scenario_id, false)}</Table.Td>
                <Table.Td>
                  {MATERIAL_NAMES[curve.scenario_material_id] ??
                    curve.scenario_material_id}
                </Table.Td>
                <Table.Td ta="right">
                  {curve.roof_age_years}
                  {curve.burnout_replacement_event && ' (replaced)'}
                </Table.Td>
                <Table.Td ta="right">
                  {curve.lookup_roof_age}
                  {curve.age_capped && ' (capped)'}
                </Table.Td>
                <Table.Td>{curve.terrain_label}</Table.Td>
                <Table.Td>{curve.climate_zone}</Table.Td>
                <Table.Td>{curve.fragility_proxy_id}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      <Text size="sm" c="dimmed">
        HAZUS building-loss proxies, averaged across the variants within each
        terrain. Not a failure probability or expected yearly damage. Points are
        the source values, joined by straight lines. The roof age is after any
        replacement at the start of the year, and the curve is looked up at roof
        age + 1, capped at 30. New tile uses the metal curve under the temporary
        tile policy, so those lines can overlap. Climate scaling changes the
        wind, not these curves. Source: {fragility.curve_provenance}.
      </Text>
    </Stack>
  )
}
