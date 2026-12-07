import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AppWorkspaceSurface, type AppWorkspaceSurfaceProps } from '@/app/app-workspace-surface'

const moduleLoads = vi.hoisted(() => ({ systems: 0 }))

vi.mock('@/components/workbook/systems-workspace', () => {
  moduleLoads.systems += 1
  return {
    SystemsWorkspace: ({ selectedItemId, onSelectItem }: {
      selectedItemId: string | null; onSelectItem(id: string): void
    }) => <main aria-label="Systems">
      <button onClick={() => onSelectItem('server:1')}>Select host</button>
      <span>{selectedItemId}</span>
    </main>,
  }
})

vi.mock('@/components/lazy-workbench-canvas', () => ({ WorkbenchCanvas: () => <main aria-label="Canvas" /> }))
vi.mock('@/components/lazy-app-surfaces', () => ({
  ExampleWorkspaceGuide: () => null,
  GettingStartedChecklist: () => null,
  InspectorPanel: () => null,
  SystemsInspectorPanel: () => null,
}))
vi.mock('@/app/port-connection-preview-overlay', () => ({ PortConnectionPreviewOverlay: () => null }))

it('loads Systems only on entry and reuses its module after a Canvas round trip', async () => {
  const select = vi.fn()
  const canvas = {
    canvas: {} as AppWorkspaceSurfaceProps['canvas'],
    inspector: { open: false } as AppWorkspaceSurfaceProps['inspector'],
  }
  const systems: AppWorkspaceSurfaceProps = {
    ...canvas,
    workbook: {
      workspace: { id: 2, projectId: 1, type: 'systems', name: 'Systems' } as never,
      project: {} as never,
      selectedItemId: 'server:2',
      onSelectItem: select,
      onCloseInspector: vi.fn(),
    },
  }
  const view = render(<AppWorkspaceSurface {...canvas} />)
  expect(screen.getByRole('main', { name: 'Canvas' })).toBeVisible()
  expect(moduleLoads.systems).toBe(0)

  view.rerender(<AppWorkspaceSurface {...systems} />)
  expect(await screen.findByRole('main', { name: 'Systems' })).toHaveTextContent('server:2')
  expect(moduleLoads.systems).toBe(1)
  fireEvent.click(screen.getByRole('button', { name: 'Select host' }))
  expect(select).toHaveBeenCalledWith('server:1')

  view.rerender(<AppWorkspaceSurface {...canvas} />)
  expect(screen.queryByRole('main', { name: 'Systems' })).not.toBeInTheDocument()
  view.rerender(<AppWorkspaceSurface {...systems} />)
  expect(screen.getByRole('main', { name: 'Systems' })).toBeVisible()
  expect(moduleLoads.systems).toBe(1)
})
