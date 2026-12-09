import { EmptyState, Heading, Stack } from 'orca'

export default function Panel() {
  return (
    <Stack gap="md">
      <Heading>On Deck</Heading>
      <EmptyState title="On Deck" description="Draft parking panel (T1 skeleton)." icon="edit" />
    </Stack>
  )
}
