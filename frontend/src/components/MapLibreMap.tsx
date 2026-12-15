// A MapLibre map of assets or regions, with an optional image layer under them
// (the wind hazard layer). Like st_folium on the Streamlit results page. Pages
// use MapView.tsx instead, which loads this file (and MapLibre) only when a map
// first shows.
// MapLibre's Map is named MapLibre here, so it doesn't hide JavaScript's own Map.
import {
  Map as MapLibre,
  NavigationControl,
  Popup,
  setWorkerUrl,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// MapLibre does its heavy lifting (like reading the dots and shapes) in a
// separate worker file. ?url has Vite serve that file and give its address,
// since MapLibre can't find it on its own once Vite has bundled MapLibre.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useRef, useState } from 'react'
import type { MapLayer } from '../pages/results/mapData'

// The same light gray base map as the Streamlit map.
const BASE_TILES =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'

setWorkerUrl(workerUrl)

const RESULTS = 'results'
const CENTERS = 'results-centers'
const WIND = 'wind'
// The results layers, so the image layer can go under them.
const RESULT_LAYERS = [
  'results-fill',
  'results-line',
  'results-circle',
  'results-centers',
]
// Past this zoom, regions are big enough to see, so their center dots go away.
const CENTERS_MAX_ZOOM = 7

// A picture laid on the map at four corners: top left, top right, bottom
// right, bottom left.
export type MapImage = {
  url: string
  coordinates: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ]
  opacity: number
}

export type MapLibreMapProps = {
  layer: MapLayer
  image?: MapImage | null
  height?: number
}

export default function MapLibreMap({
  layer,
  image = null,
  height = 520,
}: MapLibreMapProps) {
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<MapLibre | null>(null)
  const details = useRef(layer.details)
  const [loaded, setLoaded] = useState(false)

  // Make the map once, and remove it when it leaves the page.
  useEffect(() => {
    if (!container.current) return
    const created = new MapLibre({
      container: container.current,
      style: {
        version: 8,
        sources: {
          base: {
            type: 'raster',
            tiles: [BASE_TILES],
            tileSize: 256,
            attribution: 'Tiles &copy; Esri',
          },
        },
        layers: [{ id: 'base', type: 'raster', source: 'base' }],
      },
      center: [-96, 38],
      zoom: 3,
    })
    created.addControl(
      new NavigationControl({ showCompass: false }),
      'top-right',
    )
    created.on('load', () => setLoaded(true))

    // One tooltip, moved to whatever dot or shape the mouse is over.
    const tooltip = new Popup({
      closeButton: false,
      closeOnClick: false,
      maxWidth: '320px',
    })
    created.on('mousemove', (event) => {
      const layers = RESULT_LAYERS.filter((id) => created.getLayer(id))
      const [feature] = layers.length
        ? created.queryRenderedFeatures(event.point, { layers })
        : []
      const shown = feature && details.current[String(feature.properties.key)]
      created.getCanvas().style.cursor = shown ? 'pointer' : ''
      if (!shown) {
        tooltip.remove()
        return
      }
      tooltip
        .setLngLat(event.lngLat)
        .setDOMContent(tooltipContent(shown.title, shown.lines))
        .addTo(created)
    })
    created.on('mouseout', () => tooltip.remove())

    map.current = created
    return () => {
      tooltip.remove()
      created.remove()
      map.current = null
    }
  }, [])

  // Redraw the dots or shapes, and fit the map around them.
  useEffect(() => {
    details.current = layer.details
    const current = map.current
    if (!loaded || !current) return
    for (const id of RESULT_LAYERS) {
      if (current.getLayer(id)) current.removeLayer(id)
    }
    if (current.getSource(RESULTS)) current.removeSource(RESULTS)
    if (current.getSource(CENTERS)) current.removeSource(CENTERS)
    current.addSource(RESULTS, { type: 'geojson', data: layer.features })
    if (layer.kind === 'points') {
      current.addLayer({
        id: 'results-circle',
        type: 'circle',
        source: RESULTS,
        paint: {
          // A little bigger where several assets share the spot.
          'circle-radius': ['case', ['>', ['get', 'count'], 1], 10, 8],
          'circle-color': ['get', 'color'],
          'circle-opacity': 0.95,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.5,
        },
      })
    } else {
      current.addLayer({
        id: 'results-fill',
        type: 'fill',
        source: RESULTS,
        paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.74 },
      })
      current.addLayer({
        id: 'results-line',
        type: 'line',
        source: RESULTS,
        paint: { 'line-color': '#39434b', 'line-width': 1 },
      })
      // A dot at the middle of each region, on top, while zoomed out.
      current.addSource(CENTERS, { type: 'geojson', data: layer.centers })
      current.addLayer({
        id: 'results-centers',
        type: 'circle',
        source: CENTERS,
        maxzoom: CENTERS_MAX_ZOOM,
        paint: {
          'circle-radius': 6,
          'circle-color': ['get', 'color'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.5,
        },
      })
    }
    if (layer.bounds) {
      current.fitBounds(layer.bounds, { padding: 32, maxZoom: 11, duration: 0 })
    }
  }, [loaded, layer])

  // Lay the image under the dots or shapes, or take it away.
  useEffect(() => {
    const current = map.current
    if (!loaded || !current) return
    if (current.getLayer(WIND)) current.removeLayer(WIND)
    if (current.getSource(WIND)) current.removeSource(WIND)
    if (!image) return
    current.addSource(WIND, {
      type: 'image',
      url: image.url,
      coordinates: image.coordinates,
    })
    current.addLayer(
      {
        id: WIND,
        type: 'raster',
        source: WIND,
        paint: {
          'raster-opacity': image.opacity,
          // Keep each grid cell's edges sharp instead of blurring between cells.
          'raster-resampling': 'nearest',
        },
      },
      RESULT_LAYERS.find((id) => current.getLayer(id)),
    )
    // layer is a dependency so the image stays under redrawn dots or shapes.
  }, [loaded, image, layer])

  return (
    <div
      ref={container}
      style={{ width: '100%', height, borderRadius: 8, overflow: 'hidden' }}
    />
  )
}

// The tooltip's text, built as elements so asset IDs show as plain text.
function tooltipContent(title: string, lines: string[]) {
  const content = document.createElement('div')
  const heading = document.createElement('strong')
  heading.textContent = title
  content.append(heading)
  for (const line of lines) {
    content.append(document.createElement('br'), line)
  }
  return content
}
