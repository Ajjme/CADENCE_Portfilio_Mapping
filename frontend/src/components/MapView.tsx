// The map pages use. MapLibre is large, so it's downloaded the first time a
// map shows instead of when the app opens, with a spinner in the meantime.
import { Center, Loader } from '@mantine/core'
import { lazy, Suspense } from 'react'
import type { MapLibreMapProps } from './MapLibreMap'

const MapLibreMap = lazy(() => import('./MapLibreMap'))

export default function MapView(props: MapLibreMapProps) {
  return (
    <Suspense
      fallback={
        <Center h={props.height ?? 520}>
          <Loader />
        </Center>
      }
    >
      <MapLibreMap {...props} />
    </Suspense>
  )
}
