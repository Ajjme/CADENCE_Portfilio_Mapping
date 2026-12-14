// The chart pages use. Plotly is large, so it's downloaded the first time a
// chart shows instead of when the app opens, with a spinner in the meantime.
import { Skeleton } from '@mantine/core'
import { lazy, Suspense } from 'react'
import type { PlotlyChartProps } from './PlotlyChart'

const PlotlyChart = lazy(() => import('./PlotlyChart'))

export default function Chart(props: PlotlyChartProps) {
  return (
    <Suspense fallback={<Skeleton height={props.height ?? 420} radius="md" />}>
      <PlotlyChart {...props} />
    </Suspense>
  )
}
