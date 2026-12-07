import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createSharedCanvasModel } from '@homelab-inventory/viewer-model'
import { SharedCanvasViewer } from '../src'

const fixture = JSON.parse(readFileSync('docs/handoffs/lab-gd-contract-v1/fixtures/canvas-v1.json', 'utf8'))

describe('real shared canvas contract', () => {
  it('restores a non-default saved viewport without fitting on mount', () => {
    const model = createSharedCanvasModel({ ...fixture, viewport: { x: 48, y: -24, zoom: 0.65 } })
    const onIntent = vi.fn()
    const { container } = render(<SharedCanvasViewer model={model} onIntent={onIntent} />)
    expect(container.querySelector('.react-flow__viewport')).toHaveStyle({ transform: 'translate(48px,-24px) scale(0.65)' })
    expect(onIntent).not.toHaveBeenCalled()
    expect(model.viewport).toEqual({ x: 48, y: -24, zoom: 0.65 })
  })

  it('selects, clears, fits, and preserves the frozen model through keyboard input', async () => {
    const model = createSharedCanvasModel(fixture)
    const original = JSON.stringify(model)
    const onIntent = vi.fn()
    const user = userEvent.setup()
    const { container, rerender } = render(<SharedCanvasViewer model={model} onIntent={onIntent} />)
    const item = screen.getByRole('button', { name: model.items[0].name })
    await user.click(item)
    expect(onIntent).toHaveBeenLastCalledWith({ type: 'select-item', publicViewId: model.publicViewId,
      publicItemId: model.items[0].publicItemId })
    rerender(<SharedCanvasViewer model={model} selectedItemId={model.items[0].publicItemId} onIntent={onIntent} />)
    expect(item).toHaveAttribute('aria-pressed', 'true')
    item.focus()
    await user.keyboard('{Delete}{Backspace}{ArrowRight}')
    expect(item).toHaveFocus()
    expect(container.querySelectorAll('.react-flow__node')).toHaveLength(model.nodes.length)
    expect(container.querySelectorAll('.react-flow__handle')).toHaveLength(model.nodes.length * 2)
    for (const handle of container.querySelectorAll('.react-flow__handle')) {
      expect(handle).toHaveAttribute('aria-hidden', 'true')
      expect(handle).toHaveStyle({ visibility: 'hidden', pointerEvents: 'none' })
      expect(handle).not.toHaveClass('connectable')
    }
    fireEvent.click(container.querySelector('.react-flow__pane')!)
    expect(onIntent).toHaveBeenLastCalledWith({ type: 'clear-selection' })
    await user.click(screen.getByRole('button', { name: 'Fit view' }))
    expect(onIntent).toHaveBeenLastCalledWith({ type: 'fit-view' })
    expect(Object.isFrozen(model.nodes[0].position)).toBe(true)
    expect(JSON.stringify(model)).toBe(original)
    expect(container.querySelector('.react-flow__viewport')).toHaveStyle({ transform: 'translate(0px,0px) scale(1)' })
  })
})
