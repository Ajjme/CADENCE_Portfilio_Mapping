// A Plotly chart, like st.plotly_chart. Pages use Chart.tsx instead, which
// loads this file (and Plotly) only when a chart first shows.
import Plotly from 'plotly.js-basic-dist-min'
import { useEffect, useRef } from 'react'
import { CIRCAD } from '../theme'

// The look every chart shares, matching the app: the app's fonts, navy titles
// on the left, light gridlines, and no background. A chart's own layout
// still wins wherever it sets something.
const BODY_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
const AXIS = {
  gridcolor: '#e6e8ee',
  linecolor: '#c9ccd4',
  zerolinecolor: '#c9ccd4',
  tickcolor: '#c9ccd4',
  ticks: 'outside' as const,
  // Make room for the tick labels so the axis title never sits on top of them.
  automargin: true,
  title: { standoff: 12 },
}
const CHART_TEMPLATE: Plotly.Layout['template'] = {
  layout: {
    font: { family: BODY_FONT, color: CIRCAD.midnight, size: 13 },
    title: {
      font: {
        family: 'Merriweather, Georgia, serif',
        color: CIRCAD.navy,
        size: 17,
      },
      x: 0,
      xanchor: 'left',
    },
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor: 'rgba(0,0,0,0)',
    xaxis: AXIS,
    yaxis: AXIS,
    // White tooltips with dark text, instead of white text on each line's
    // color, which is hard to read on the lighter colors like gold.
    hoverlabel: {
      bgcolor: '#ffffff',
      bordercolor: '#c9ccd4',
      font: { family: BODY_FONT, color: CIRCAD.midnight },
    },
  },
}

export type PlotlyChartProps = {
  data: Plotly.Data[]
  layout?: Partial<Plotly.Layout>
  height?: number
}

export default function PlotlyChart({
  data,
  layout,
  height = 420,
}: PlotlyChartProps) {
  const container = useRef<HTMLDivElement>(null)

  // Redraw whenever the data or layout changes.
  useEffect(() => {
    if (!container.current) return
    Plotly.react(
      container.current,
      data,
      {
        template: CHART_TEMPLATE,
        autosize: true,
        height,
        margin: { l: 70, r: 20, t: 40, b: 50 },
        ...layout,
      },
      { displaylogo: false, responsive: true },
    )
  }, [data, layout, height])

  // Free Plotly's memory when the chart leaves the page.
  useEffect(() => {
    const element = container.current
    return () => {
      if (element) Plotly.purge(element)
    }
  }, [])

  return <div ref={container} style={{ width: '100%' }} />
}
