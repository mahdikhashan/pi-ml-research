import { Center, Stack, Text, Title } from '@mantine/core'

export function Welcome() {
  return (
    <Center h="100%">
      <Stack align="center" gap={6} maw={520}>
        <img src="./icon-256.png" alt="pi-ml-research" width={88} height={88} style={{ marginBottom: 8, borderRadius: 20 }} />
        <Title order={3}>No research yet</Title>
        <Text c="dimmed" ta="center" size="sm">Create a research with <b>New research</b>: start empty and add papers, start from every paper in your library, or load a corpus such as NeurIPS 2026.</Text>
      </Stack>
    </Center>
  )
}
