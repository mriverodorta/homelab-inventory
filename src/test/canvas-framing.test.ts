import { getViewportForBounds } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import baseline from '../../test/react-flow-migration/framing-v12.json'
import { CANVAS_INITIAL_FIT_PADDING, CANVAS_FIT_ALL_PADDING } from '@/components/canvas/canvas-framing'

describe('v12 application framing', () => {
  for (const fixture of baseline.cases.filter(value => value.mode !== 'viewer' && value.scene !== 'empty')) {
    it(`${fixture.mode} ${fixture.scene} ${fixture.width}x${fixture.height}`, () => {
      const padding = fixture.mode === 'initial' ? CANVAS_INITIAL_FIT_PADDING : CANVAS_FIT_ALL_PADDING
      const actual = getViewportForBounds(fixture.bounds, fixture.width, fixture.height, fixture.minZoom, fixture.maxZoom, padding)
      expect(Math.abs(actual.x - fixture.expected.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(actual.y - fixture.expected.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(actual.zoom - fixture.expected.zoom)).toBeLessThanOrEqual(0.001)
    })
  }
})
