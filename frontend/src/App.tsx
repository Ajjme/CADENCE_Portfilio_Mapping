// The app shell: a header, a sidebar for switching pages, and the current page.
// Works like Streamlit's page sidebar - picking a page shows that page's file.
import {
  AppShell,
  Box,
  Burger,
  Divider,
  Group,
  Image,
  NavLink,
  Text,
  Title,
} from '@mantine/core'
import { useDisclosure } from '@mantine/hooks'
import { useState } from 'react'
// circad.org's white logo, for the dark header.
import circadLogo from './assets/circad-logo-white.png'
import { CIRCAD } from './theme'
import PortfolioPage from './pages/PortfolioPage'
import ResultsPage from './pages/ResultsPage'

type PageId = 'portfolio' | 'results'

const PAGES: { id: PageId; label: string }[] = [
  { id: 'portfolio', label: 'Asset Portfolio' },
  // Short, so it fits on one line in the sidebar. The page title says it in full.
  { id: 'results', label: 'Results' },
]

function App() {
  // Which page is showing. Changing it re-renders the app with the new page.
  const [page, setPage] = useState<PageId>('portfolio')
  // The run the Results page shows, like the active run in Streamlit's
  // session state. Kept here so it stays put when switching pages.
  const [runId, setRunId] = useState<string | null>(null)
  // On small screens the sidebar folds into a menu button.
  const [sidebarOpen, { toggle: toggleSidebar }] = useDisclosure()

  return (
    <AppShell
      header={{ height: 64 }}
      navbar={{
        width: 260,
        breakpoint: 'sm',
        collapsed: { mobile: !sidebarOpen },
      }}
      padding="md"
    >
      {/* A midnight header, like circad.org's hero, with its logo and the app name. */}
      <AppShell.Header bg={CIRCAD.midnight}>
        <Group h="100%" px="md">
          <Burger
            opened={sidebarOpen}
            onClick={toggleSidebar}
            hiddenFrom="sm"
            size="sm"
            color="white"
            aria-label="Toggle navigation"
          />
          <Image src={circadLogo} alt="CIRCAD" h={34} w="auto" />
          <Divider
            orientation="vertical"
            h={28}
            my="auto"
            color="rgba(255, 255, 255, 0.35)"
          />
          <Title order={3} c="white">
            CADENCE
          </Title>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="sm" bg={CIRCAD.whisper}>
        {PAGES.map((item) => (
          <NavLink
            key={item.id}
            component="button"
            label={item.label}
            active={page === item.id}
            onClick={() => setPage(item.id)}
          />
        ))}
      </AppShell.Navbar>

      {/* A column, so the footer sits at the bottom of short pages too. */}
      <AppShell.Main style={{ display: 'flex', flexDirection: 'column' }}>
        {/* Centered and no wider than 1,400 px, so lines and tables don't
            stretch across wide screens. */}
        <Box maw={1400} w="100%" mx="auto" mb="xl">
          {page === 'portfolio' && (
            <PortfolioPage
              onRunFinished={(newRunId) => {
                // Open the finished run on the Results page.
                setRunId(newRunId)
                setPage('results')
              }}
            />
          )}
          {page === 'results' && (
            <ResultsPage runId={runId} onRunChange={setRunId} />
          )}
        </Box>

        {/* At the end of the page, not fixed to the window, so it only shows
            once you scroll to the bottom. The negative margins stretch it past
            the page padding to the edges. */}
        <Box
          component="footer"
          bg={CIRCAD.midnight}
          mx="calc(var(--mantine-spacing-md) * -1)"
          mb="calc(var(--mantine-spacing-md) * -1)"
          style={{ marginTop: 'auto' }}
          py="sm"
        >
          <Text size="xs" ta="center" c="rgba(255, 255, 255, 0.75)">
            CIRCAD · Duke University · University of Georgia
          </Text>
        </Box>
      </AppShell.Main>
    </AppShell>
  )
}

export default App
