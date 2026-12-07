// Layout pieces shared by the Settings pages: a page title, a section, and a labelled row.
import { Stack, Text } from '@mantine/core'

export function PageTitle({ children, intro }: { children: React.ReactNode; intro?: React.ReactNode }) {
  return (
    <div>
      <Text className="settings-section-title" fz={12}>{children}</Text>
      {intro && <Text size="sm" c="dimmed" mt={6}>{intro}</Text>}
    </div>
  )
}

export function Section({ title, intro, children }: { title: string; intro?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Stack gap={0}>
      <Text className="settings-section-title" mb={intro ? 2 : 6}>{title}</Text>
      {intro && <Text size="xs" c="dimmed" mb={8}>{intro}</Text>}
      {children}
    </Stack>
  )
}

export function Row({ label, description, children }: { label: React.ReactNode; description?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div className="grow">
        <Text size="sm">{label}</Text>
        {description && <Text size="xs" c="dimmed">{description}</Text>}
      </div>
      {children}
    </div>
  )
}

export const errorText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
