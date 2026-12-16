// The wind hazard map layer: one image per return period, plus a legend file,
// on Cloudflare R2 next to the precomputed data. The browser loads them
// straight from there, not through the backend. CADENCE/Data/Precomputed/README.md
// says how they're built and uploaded.

// Where the images and legend file are. Set VITE_WIND_MAP_URL to use another copy.
export const WIND_MAP_URL: string =
  import.meta.env.VITE_WIND_MAP_URL ??
  'https://pub-70415b32649b4091baaff3a091a87a07.r2.dev/precomputed/v2/map'

// One 5 mph band of gusts and its color. The first band also covers lower
// gusts, and the last band higher ones.
export type WindBand = { low_mph: number; high_mph: number; color: string }

// wind_gusts.json, written by cadence.reference_data.wind_map.
export type WindMapLegend = {
  layer: string
  units: string
  // The images' corners: top left, top right, bottom right, bottom left.
  coordinates: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ]
  width: number
  height: number
  // Keyed by return period, like "100".
  images: Record<string, { file: string; bands: WindBand[] }>
  source: string
  updated_at: string
}

export async function getWindMapLegend(): Promise<WindMapLegend> {
  const response = await fetch(`${WIND_MAP_URL}/wind_gusts.json`)
  if (!response.ok) {
    throw new Error(
      `The wind map legend didn't load (${response.status}). Check that it's on R2.`,
    )
  }
  return (await response.json()) as WindMapLegend
}

export function windImageUrl(file: string) {
  return `${WIND_MAP_URL}/${file}`
}
