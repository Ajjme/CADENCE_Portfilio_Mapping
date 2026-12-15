// Map tab: like the Streamlit "Replacement Opportunities" maps. Each asset (or
// ZIP, county, or state) colored by its final NPV or avoided damage for one
// replacement option, with the wind hazard layer underneath if picked. Always
// the whole portfolio, whichever asset is picked at the top of the page.
import {
  Alert,
  Box,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
} from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { getOpportunityMap } from '../../api/runs'
import {
  getWindMapLegend,
  windImageUrl,
  type WindBand,
  type WindMapLegend,
} from '../../api/windMap'
import MapView from '../../components/MapView'
import { formatUsd, scenarioLabel } from './labels'
import {
  GAIN_COLOR,
  LOSS_COLOR,
  MISSING_COLOR,
  REGION_NAMES,
  ZERO_COLOR,
  mapLayer,
  replacementMix,
  type MapRegion,
  type OpportunityMap,
} from './mapData'
import LoadingBlock from '../../components/LoadingBlock'

type Metric = OpportunityMap['metric']
type Scenario = OpportunityMap['scenario']

const METRICS = [
  { value: 'net_present_value_usd', label: 'Final NPV' },
  {
    value: 'cumulative_avoided_damage_usd',
    label: 'Cumulative avoided damage',
  },
]
const SCENARIOS = [
  { value: 'BEST', label: 'Best replacement' },
  { value: 'NEW_ASPHALT', label: 'New asphalt' },
  { value: 'NEW_METAL', label: 'New metal' },
  { value: 'NEW_TILE', label: 'New tile' },
]
const GROUPS = [
  { value: 'asset', label: 'Asset' },
  { value: 'zip', label: 'ZIP' },
  { value: 'county', label: 'County' },
  { value: 'state', label: 'State' },
]
// The wind picker's value for no wind layer.
const WIND_OFF = 'off'
// Light enough that state lines and place names show through.
const WIND_OPACITY = 0.45

export default function MapTab({ runId }: { runId: string }) {
  const [metric, setMetric] = useState<Metric>('net_present_value_usd')
  const [scenario, setScenario] = useState<Scenario>('BEST')
  const [region, setRegion] = useState<MapRegion>('asset')
  const [average, setAverage] = useState(false)
  const [windPeriod, setWindPeriod] = useState(WIND_OFF)

  const opportunities = useQuery({
    queryKey: ['map', runId, metric, scenario, region, average],
    queryFn: () =>
      getOpportunityMap(runId, { metric, scenario, region, average }),
  })
  // The same for every run, so it's loaded once.
  const wind = useQuery({
    queryKey: ['wind-map-legend'],
    queryFn: getWindMapLegend,
    staleTime: Infinity,
  })

  const layer = useMemo(
    () => (opportunities.data ? mapLayer(opportunities.data) : null),
    [opportunities.data],
  )
  const windImage = wind.data?.images[windPeriod]
  const image = useMemo(
    () =>
      wind.data && windImage
        ? {
            url: windImageUrl(windImage.file),
            coordinates: wind.data.coordinates,
            opacity: WIND_OPACITY,
          }
        : null,
    [wind.data, windImage],
  )

  return (
    <Stack>
      <Group align="end">
        <Box>
          <Text size="sm" fw={500} mb={4}>
            Show
          </Text>
          <SegmentedControl
            data={METRICS}
            value={metric}
            onChange={(value) => setMetric(value as Metric)}
          />
        </Box>
        <Select
          label="Replacement"
          data={SCENARIOS}
          value={scenario}
          onChange={(value) => value && setScenario(value as Scenario)}
          allowDeselect={false}
          w={200}
        />
        <Box>
          <Text size="sm" fw={500} mb={4}>
            Group by
          </Text>
          <SegmentedControl
            data={GROUPS}
            value={region}
            onChange={(value) => setRegion(value as MapRegion)}
          />
        </Box>
        <Box>
          <Text size="sm" fw={500} mb={4}>
            Regions show
          </Text>
          <SegmentedControl
            data={[
              { value: 'total', label: 'Total' },
              { value: 'average', label: 'Average per asset' },
            ]}
            value={average ? 'average' : 'total'}
            onChange={(value) => setAverage(value === 'average')}
            disabled={region === 'asset'}
          />
        </Box>
        <Select
          label="Wind hazard layer"
          data={windOptions(wind.data)}
          value={windPeriod}
          onChange={(value) => value && setWindPeriod(value)}
          allowDeselect={false}
          disabled={!wind.data}
          w={180}
        />
      </Group>
      {wind.isError && (
        <Text size="sm" c="orange">
          The wind hazard layer is unavailable: {wind.error.message}
        </Text>
      )}

      {opportunities.isPending && <LoadingBlock />}
      {opportunities.isError && (
        <Alert color="red" title="The map can't be loaded">
          {opportunities.error.message}
        </Alert>
      )}
      {opportunities.data && layer && (
        <>
          {opportunities.data.unassigned_count > 0 && (
            <Alert color="orange">
              {unassignedMessage(opportunities.data)}
            </Alert>
          )}
          <MapView layer={layer} image={image} />
          <Group align="start" gap="xl">
            <ValueLegend map={opportunities.data} domain={layer.domain} />
            {windImage && (
              <WindLegend period={windPeriod} bands={windImage.bands} />
            )}
          </Group>
          <MapTable map={opportunities.data} />
        </>
      )}
    </Stack>
  )
}

// Like "3 assets have no ZIP ID, so they're left off the map."
function unassignedMessage(map: OpportunityMap) {
  const count = map.unassigned_count
  const name = map.region === 'asset' ? 'region' : REGION_NAMES[map.region]
  const assets =
    count === 1 ? '1 asset has' : `${count.toLocaleString('en-US')} assets have`
  return `${assets} no ${name} ID, so ${count === 1 ? "it's" : "they're"} left off the map.`
}

function windOptions(legend?: WindMapLegend) {
  const periods = legend
    ? Object.keys(legend.images).sort((a, b) => Number(a) - Number(b))
    : []
  return [
    { value: WIND_OFF, label: 'Off' },
    ...periods.map((period) => ({
      value: period,
      label: `${period}-year gusts`,
    })),
  ]
}

// The red-to-teal scale, labeled at both ends and zero. domain is the map's
// own, so shared asset dots (colored by their total) fit the scale too.
function ValueLegend({ map, domain }: { map: OpportunityMap; domain: number }) {
  return (
    <Stack gap={4} w={280}>
      <Text size="sm" fw={500}>
        {map.label}
        {map.region !== 'asset' &&
          (map.average ? ' (average per asset)' : ' (total)')}{' '}
        · real 2026 USD
      </Text>
      <Box
        h={12}
        style={{
          borderRadius: 4,
          background: `linear-gradient(to right, ${LOSS_COLOR}, ${ZERO_COLOR}, ${GAIN_COLOR})`,
        }}
      />
      <Group justify="space-between">
        <Text size="xs">{formatUsd(-domain)}</Text>
        <Text size="xs">$0</Text>
        <Text size="xs">{formatUsd(domain)}</Text>
      </Group>
      <Group gap={6}>
        <Box
          w={12}
          h={12}
          style={{ borderRadius: 2, background: MISSING_COLOR }}
        />
        <Text size="xs">Unavailable</Text>
      </Group>
    </Stack>
  )
}

// The wind bands as one strip of colors, labeled at both ends.
function WindLegend({ period, bands }: { period: string; bands: WindBand[] }) {
  const first = bands[0]
  const last = bands[bands.length - 1]
  return (
    <Stack gap={4} w={280}>
      <Text size="sm" fw={500}>
        {period}-year 3-second gust · mph
      </Text>
      <Group
        gap={0}
        wrap="nowrap"
        h={12}
        style={{ borderRadius: 4, overflow: 'hidden' }}
      >
        {bands.map((band) => (
          <Box
            key={band.low_mph}
            h={12}
            style={{ flex: 1, background: band.color }}
            title={`${band.low_mph}-${band.high_mph} mph`}
          />
        ))}
      </Group>
      <Group justify="space-between">
        <Text size="xs">{first.low_mph} or less</Text>
        <Text size="xs">{last.high_mph}+</Text>
      </Group>
      <Text size="xs" c="dimmed">
        Baseline gusts in 5 mph bands, before climate scaling.
      </Text>
    </Stack>
  )
}

// The values on the map as a table, so they can be read and compared exactly.
function MapTable({ map }: { map: OpportunityMap }) {
  if (map.region === 'asset') {
    return (
      <Table.ScrollContainer minWidth={600}>
        <Table striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Asset</Table.Th>
              <Table.Th>Replacement</Table.Th>
              <Table.Th ta="right">{map.label}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {map.assets.map((asset) => (
              <Table.Tr key={asset.asset_id}>
                <Table.Td>{asset.asset_id}</Table.Td>
                <Table.Td>
                  {asset.scenario_id
                    ? scenarioLabel(asset.scenario_id, false)
                    : 'Unavailable'}
                </Table.Td>
                <Table.Td ta="right">{formatUsd(asset.value)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    )
  }
  const name = REGION_NAMES[map.region]
  return (
    <Table.ScrollContainer minWidth={600}>
      <Table striped>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{name}</Table.Th>
            <Table.Th ta="right">Assets</Table.Th>
            <Table.Th ta="right">Missing</Table.Th>
            <Table.Th>Replacements</Table.Th>
            <Table.Th ta="right">
              {map.label}
              {map.average ? ' (average)' : ' (total)'}
            </Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {map.regions.map((region) => (
            <Table.Tr key={region.region_id}>
              <Table.Td>{region.region_id}</Table.Td>
              <Table.Td ta="right">{region.asset_count}</Table.Td>
              <Table.Td ta="right">{region.missing_count}</Table.Td>
              <Table.Td>{replacementMix(region.replacement_mix)}</Table.Td>
              <Table.Td ta="right">{formatUsd(region.value)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  )
}
