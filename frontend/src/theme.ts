// App-wide colors and fonts, like theme.py in the Streamlit app.
// Every Mantine component reads from here, so a change here shows up everywhere.
// The colors and heading font are CIRCAD's, from circad.org (12/14/26).
import {
  Button,
  createTheme,
  NavLink,
  Table,
  Tabs,
  Title,
  type MantineColorsTuple,
} from '@mantine/core'

// CIRCAD's colors, for the few places that set a color directly.
export const CIRCAD = {
  // Links, headings, and the navigation.
  navy: '#001e62',
  // The site's navigation text, hero, and footer.
  midnight: '#091123',
  // The site's buttons.
  copper: '#c84e00',
  // Dates on the site's news cards.
  gold: '#e89923',
  // The site's light gray section backgrounds and cards.
  whisper: '#f3f2f1',
}

// Mantine wants each color in 10 shades, lightest first. Shade 6 is CIRCAD's
// own color, the one buttons and links use. The rest are it mixed with white
// (lighter) or black (darker), for hover states and light backgrounds.
const navy: MantineColorsTuple = [
  '#ebedf2',
  '#d1d6e3',
  '#adb7cd',
  '#8593b4',
  '#5c6f9b',
  '#2e467e',
  '#001e62',
  '#001a53',
  '#001545',
  '#001036',
]

const copper: MantineColorsTuple = [
  '#fbf1eb',
  '#f5dfd1',
  '#edc6ad',
  '#e5aa85',
  '#dc8e5c',
  '#d26e2e',
  '#c84e00',
  '#aa4200',
  '#8c3700',
  '#6e2b00',
]

export const theme = createTheme({
  colors: { navy, copper },
  // Tabs, checkboxes, the active page in the sidebar, and links.
  primaryColor: 'navy',
  primaryShade: 6,
  // The same system font circad.org uses for everything but headings.
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  // Text in midnight instead of pure black, like circad.org.
  black: CIRCAD.midnight,
  // Merriweather is loaded in main.tsx.
  headings: { fontFamily: 'Merriweather, Georgia, serif', fontWeight: '700' },
  components: {
    // Square copper buttons with bold text, like the ones on circad.org.
    // variant="light" buttons (like Download results) get a copper outline
    // instead of Mantine's pale fill, which the site never uses.
    Button: Button.extend({
      defaultProps: { color: 'copper', radius: 0 },
      styles: { label: { fontWeight: 600 } },
      vars: (_theme, props) =>
        props.variant === 'light'
          ? {
              root: {
                '--button-bg': 'white',
                '--button-hover': CIRCAD.whisper,
                '--button-color': CIRCAD.copper,
                '--button-bd': `1px solid ${CIRCAD.copper}`,
              },
            }
          : { root: {} },
    }),
    // Sidebar pages in bold capitals, like circad.org's menu. The open page
    // is copper with a copper bar on its left instead of a shaded box.
    NavLink: NavLink.extend({
      vars: (_theme, props) => ({
        root: {
          '--nl-bg': 'transparent',
          '--nl-hover': 'rgba(9, 17, 35, 0.05)',
          '--nl-color': props.active ? CIRCAD.copper : CIRCAD.midnight,
        },
        // Mantine wants this part listed even when nothing in it changes.
        children: {},
      }),
      styles: (_theme, props) => ({
        root: {
          borderLeft: `3px solid ${props.active ? CIRCAD.copper : 'transparent'}`,
        },
        label: { fontWeight: 600, fontSize: 15, textTransform: 'uppercase' },
      }),
    }),
    // Copper under the open tab, to match the open page in the sidebar.
    Tabs: Tabs.extend({ defaultProps: { color: 'copper' } }),
    // Table headers on a whisper-gray band in small bold capitals. Numbers
    // take the same width per digit, so dollar columns line up.
    Table: Table.extend({
      styles: {
        th: {
          backgroundColor: CIRCAD.whisper,
          color: CIRCAD.midnight,
          fontSize: 'var(--mantine-font-size-xs)',
          fontWeight: 600,
          letterSpacing: '0.03em',
          textTransform: 'uppercase',
        },
        td: { fontVariantNumeric: 'tabular-nums' },
      },
    }),
    // Navy headings, like circad.org's.
    Title: Title.extend({ defaultProps: { c: 'navy' } }),
  },
})
