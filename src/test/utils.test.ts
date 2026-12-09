import { describe, expect, it } from 'vitest'
import { cn } from '../lib/utils'

describe('class name merging', () => {
  it('preserves conditional inputs and responsive overrides', () => {
    expect(cn('p-2 md:p-4', false, { hidden: false, flex: true }, ['p-3', 'md:p-6']))
      .toBe('flex p-3 md:p-6')
  })

  it('merges numeric implicit grid tracks with their replacement values', () => {
    expect(cn('auto-cols-2', 'auto-cols-fr')).toBe('auto-cols-fr')
    expect(cn('auto-rows-3', 'auto-rows-min')).toBe('auto-rows-min')
  })

  it('retains the overflow constraints when overriding truncated text clipping', () => {
    expect(cn('overflow-visible whitespace-normal text-clip', 'truncate')).toBe('truncate')
    expect(cn('truncate', 'text-clip')).toBe('truncate text-clip')
  })

  it('combines independent containment rules and supports a complete reset', () => {
    expect(cn('contain-size', 'contain-layout')).toBe('contain-size contain-layout')
    expect(cn('contain-size contain-layout', 'contain-none')).toBe('contain-none')
  })
})
