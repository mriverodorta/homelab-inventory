import { getViewportForBounds } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import baseline from '../../../test/react-flow-migration/framing-v12.json'
import { VIEWER_FIT_PADDING } from '../src/canvas-framing'

describe('v12 standalone viewer framing', () => {
  for (const fixture of baseline.cases.filter(value => value.mode === 'viewer' && value.scene !== 'empty')) {
    it(`${fixture.scene} ${fixture.width}x${fixture.height}`, () => {
      const actual = getViewportForBounds(fixture.bounds, fixture.width, fixture.height, fixture.minZoom, fixture.maxZoom, VIEWER_FIT_PADDING)
      expect(Math.abs(actual.x - fixture.expected.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(actual.y - fixture.expected.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(actual.zoom - fixture.expected.zoom)).toBeLessThanOrEqual(0.001)
    })
  }
})
