// Names, colors, and number formats shared by the Results page tabs.
import type { Schemas } from '../../api/client'

// One replacement option's final results, for the portfolio or one asset.
export type Outcome = Schemas['PortfolioScenario'] | Schemas['AssetScenario']

export const SCENARIOS = [
  'BASELINE_CURRENT',
  'NEW_ASPHALT',
  'NEW_METAL',
  'NEW_TILE',
] as const

// The three options a roof can be replaced with.
export const REPLACEMENTS = ['NEW_ASPHALT', 'NEW_METAL', 'NEW_TILE'] as const

// Every chart color in the app comes from these eight, built around CIRCAD's
// colors (its logo blue and red, its copper and gold). Each set below was
// checked so neighboring colors stay apart for colorblind readers too.
const BLUE = '#3f6db0'
const COPPER = '#c8541a'
const TEAL = '#2a9d8f'
const GOLD = '#c08410'
const VIOLET = '#7a5cc0'
const RED = '#b42f42'
const GREEN = '#6b9a2e'
const PINK = '#d0619a'
// For what the other colors are compared against, like the installed roofs.
const BASELINE_GRAY = '#8a909a'
const UNKNOWN_GRAY = '#c4c8ce'

// One color per roof material, used everywhere a material or the option that
// installs it appears: asphalt is always blue, metal teal, and tile copper.
export const MATERIAL_COLORS: Record<string, string> = {
  OFFICIAL_ASPHALT: BLUE,
  OFFICIAL_METAL: TEAL,
  OFFICIAL_TILE: COPPER,
  UNKNOWN: UNKNOWN_GRAY,
}

// The installed roofs are the baseline, so they're gray.
export const SCENARIO_COLORS: Record<string, string> = {
  BASELINE_CURRENT: BASELINE_GRAY,
  NEW_ASPHALT: MATERIAL_COLORS.OFFICIAL_ASPHALT,
  NEW_METAL: MATERIAL_COLORS.OFFICIAL_METAL,
  NEW_TILE: MATERIAL_COLORS.OFFICIAL_TILE,
}

// Cost parts, in the order they stack.
export const COST_COLORS: Record<string, string> = {
  material_usd: BLUE,
  labor_usd: GOLD,
  repair_usd: RED,
  loss_of_use_usd: TEAL,
  disposal_usd: VIOLET,
  carbon_usd: GREEN,
}

// Roof materials by their official IDs.
export const MATERIAL_NAMES: Record<string, string> = {
  OFFICIAL_ASPHALT: 'Asphalt',
  OFFICIAL_METAL: 'Metal',
  OFFICIAL_TILE: 'Tile',
}

// One color per asset when a chart shows several, in this order.
export const ASSET_COLORS = [BLUE, COPPER, TEAL, GOLD, VIOLET, RED, GREEN, PINK]

// The asset picker's value for the whole portfolio.
export const PORTFOLIO = '__portfolio__'

export function scenarioLabel(scenarioId: string, portfolio: boolean) {
  switch (scenarioId) {
    case 'BASELINE_CURRENT':
      return portfolio ? 'Installed roofs' : 'Installed roof'
    case 'NEW_ASPHALT':
      return 'New asphalt'
    case 'NEW_METAL':
      return 'New metal'
    case 'NEW_TILE':
      return 'New tile'
    default:
      return scenarioId
  }
}

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
})

// Dollars with no cents, like "-$38,783". Missing values say so instead of
// showing $0, since a missing total means at least one asset had no value.
export function formatUsd(value: number | null | undefined) {
  return value === null || value === undefined
    ? 'Unavailable'
    : usd.format(value)
}

// The option with the highest final NPV, or undefined when any option's NPV
// is missing - a missing value could have been the highest.
export function bestOption(outcomes: Outcome[]): string | undefined {
  let best: { scenarioId: string; npv: number } | undefined
  for (const scenarioId of REPLACEMENTS) {
    const npv = outcomes.find(
      (row) => row.scenario_id === scenarioId,
    )?.net_present_value_usd
    if (npv === null || npv === undefined) return undefined
    if (!best || npv > best.npv) best = { scenarioId, npv }
  }
  return best?.scenarioId
}
