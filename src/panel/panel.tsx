// The sidebar icon's panel: showing it opens the graph in the center pane.
import { atom, Button, Callout, on, plugin, read, set, Spinner, Stack, Text, type PanelContext } from 'orca'
import '../protocol'

const opening = atom(false)
const opened = atom<string | null>(null)
const failure = atom<string | null>(null)

async function openGraph(): Promise<void> {
  if (read(opening)) {
    return
  }
  set(opening, true)
  set(failure, null)
  try {
    set(opened, (await plugin.request('graph.open', {})).workspace)
  } catch (error) {
    set(failure, error instanceof Error ? error.message : String(error))
  } finally {
    set(opening, false)
  }
}

export function setup(ctx: PanelContext): void {
  let workspace: string | undefined
  ctx.subscriptions.push(
    on('workspace.changed', ({ context }) => {
      if (context?.workspaceId !== workspace) {
        workspace = context?.workspaceId
        set(opened, null)
        set(failure, null)
      }
    })
  )
  void openGraph()
}

export default function Panel() {
  const name = read(opened)
  const error = read(failure)
  return (
    <Stack gap="md">
      {error ? <Callout tone="danger" title="Could not open the graph">{error}</Callout> : null}
      {read(opening) ? <Spinner label="Opening the graph" /> : (
        <Text muted size="sm">{name ? `The graph of ${name} is open in the center pane.` : 'Open the graph of this workspace.'}</Text>
      )}
      <Button icon="branch" onPress={() => void openGraph()}>Open Git Graph</Button>
    </Stack>
  )
}
