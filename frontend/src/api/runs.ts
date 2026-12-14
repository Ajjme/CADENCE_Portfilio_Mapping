// Running an analysis and reading its results, for the Results page.
// Leave out assetId to get the whole portfolio.
import { apiUrl, postJson, request, type Schemas } from './client'

function runPath(runId: string, rest = '') {
  return `/api/runs/${encodeURIComponent(runId)}${rest}`
}

// Runs the Alternative Analysis. Resolves when the run finishes, which can
// take a few minutes.
export function runAnalysis(run: Schemas['RunRequest']) {
  return postJson<Schemas['RunInfo']>('/api/runs', run)
}

// The run's settings and asset count.
export function getRun(runId: string) {
  return request<Schemas['RunInfo']>(runPath(runId))
}

// Final NPV and the other results by asset and replacement option, plus
// portfolio totals.
export function getRunSummary(runId: string) {
  return request<Schemas['RunSummary']>(runPath(runId, '/summary'))
}

// One yearly result for each replacement option, for the time series chart.
// metric is a key from getSettings().metrics - net present value if left out.
export function getRunSeries(
  runId: string,
  options: { metric?: string; assetId?: string } = {},
) {
  return request<Schemas['Series']>(runPath(runId, '/series'), {
    query: { metric: options.metric, asset_id: options.assetId },
  })
}

// One year's costs for each replacement option, for the cost allocation chart.
export function getCostAllocations(
  runId: string,
  year: number,
  assetId?: string,
) {
  return request<Schemas['CostAllocations']>(
    runPath(runId, '/cost-allocations'),
    { query: { year, asset_id: assetId } },
  )
}

// A link that downloads the whole run as one Excel file.
export function runExportUrl(runId: string) {
  return apiUrl(runPath(runId, '/export'))
}

// The Market Study already saved for this payback limit. Fails with a 404
// ApiError when it hasn't been run with these settings yet.
export function getMarketStudy(runId: string, maxPaybackYears?: number) {
  return request<Schemas['MarketStudy']>(runPath(runId, '/market-study'), {
    query: { max_payback_years: maxPaybackYears },
  })
}

// Runs the Market Study for the whole portfolio. Leave out maxPaybackYears
// for no payback limit. Resolves when it finishes.
export function runMarketStudy(runId: string, maxPaybackYears?: number) {
  return postJson<Schemas['MarketStudy']>(runPath(runId, '/market-study'), {
    max_payback_years: maxPaybackYears ?? null,
  })
}

// Each asset's 3-second gust at every return period, for the return period
// chart. Leave out year for the baseline gusts, or give a modeled year for its
// climate-scaled gusts.
export function getWindReturnPeriods(
  runId: string,
  options: { year?: number; assetId?: string } = {},
) {
  return request<Schemas['WindReturnPeriods']>(
    runPath(runId, '/wind-return-periods'),
    { query: { year: options.year, asset_id: options.assetId } },
  )
}

// The roof fragility curve each asset used for every replacement option in
// one year, for the fragility chart.
export function getFragilityCurves(
  runId: string,
  year: number,
  assetId?: string,
) {
  return request<Schemas['FragilityCurves']>(
    runPath(runId, '/fragility-curves'),
    { query: { year, asset_id: assetId } },
  )
}

// Where each asset is and its result for one replacement option, for the
// opportunity map. Leave out region (or pass 'asset') for one dot per asset,
// or group by ZIP, county, or state to also get those regions' shapes.
export function getOpportunityMap(
  runId: string,
  options: {
    metric?: Schemas['OpportunityMap']['metric']
    scenario?: Schemas['OpportunityMap']['scenario']
    region?: Schemas['OpportunityMap']['region']
    average?: boolean
  } = {},
) {
  return request<Schemas['OpportunityMap']>(runPath(runId, '/map'), {
    query: {
      metric: options.metric,
      scenario: options.scenario,
      region: options.region,
      average:
        options.average === undefined ? undefined : String(options.average),
    },
  })
}
