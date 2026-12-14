// A gray placeholder in the shape of what's loading (a chart, then a couple of
// lines of text), shown instead of a spinner so the page doesn't jump when the
// content arrives.
import { Skeleton, Stack } from '@mantine/core'

export default function LoadingBlock({ height = 420 }: { height?: number }) {
  return (
    <Stack gap="sm" aria-busy="true" aria-label="Loading">
      <Skeleton height={height} radius="md" />
      <Skeleton height={12} width="60%" />
      <Skeleton height={12} width="40%" />
    </Stack>
  )
}
