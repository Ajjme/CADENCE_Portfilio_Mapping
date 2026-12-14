// The map pages use. MapLibre is large, so it's downloaded the first time a
// map shows instead of when the app opens, with a spinner in the meantime.
import { Skeleton } from '@mantine/core'
import { lazy, Suspense } from 'react'
import type { MapLibreMapProps } from './MapLibreMap'

const MapLibreMap = lazy(() => import('./MapLibreMap'))

export default function MapView(props: MapLibreMapProps) {
  return (
    <Suspense fallback={<Skeleton height={props.height ?? 520} radius="md" />}>
      <MapLibreMap {...props} />
    </Suspense>
  )
}
