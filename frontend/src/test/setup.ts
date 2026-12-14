// Runs before every test file. Adds matchers like toBeInTheDocument(), clears the
// page between tests, and fills in browser features Mantine needs that jsdom lacks.
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

afterEach(() => cleanup())

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
})

class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = ResizeObserver

// Mantine scrolls a dropdown's options into view, which jsdom can't do.
Element.prototype.scrollIntoView = () => {}

// Plotly draws with browser features jsdom doesn't have, so tests use a
// stand-in that draws nothing. Tests check the numbers around the charts.
vi.mock('plotly.js-basic-dist-min', () => ({
  default: { react: vi.fn(), purge: vi.fn() },
}))

// MapLibre draws with WebGL, which jsdom doesn't have either, so tests use a
// stand-in map that draws nothing. Tests check the tables and legends.
vi.mock('maplibre-gl', () => {
  class Map {
    on() {
      return this
    }
    addControl() {
      return this
    }
    remove() {}
  }
  class Popup {
    remove() {
      return this
    }
  }
  class NavigationControl {}
  return { Map, Popup, NavigationControl, setWorkerUrl: () => {} }
})
vi.mock('maplibre-gl/dist/maplibre-gl.css', () => ({}))
