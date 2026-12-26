import { describe, expect, it } from 'vitest'
import { clampTo, dragValue, formatNumber, parseNumber, roundTo } from '../src/ui/numbers'

describe('typed numbers', () => {
  it('reads plain numbers, a comma as decimal point, and a trailing unit', () => {
    expect(parseNumber('12')).toBe(12)
    expect(parseNumber(' -3.5 ')).toBe(-3.5)
    expect(parseNumber('1,5')).toBe(1.5)
    expect(parseNumber('50%')).toBe(50)
    expect(parseNumber('12 px')).toBe(12)
    expect(parseNumber('.25')).toBe(0.25)
    expect(parseNumber('+4')).toBe(4)
  })
  it('refuses text that is not a number', () => {
    expect(parseNumber('')).toBeNull()
    expect(parseNumber('abc')).toBeNull()
    expect(parseNumber('1 2')).toBeNull()
    expect(parseNumber('--3')).toBeNull()
  })
  it('clamps into the range', () => {
    expect(clampTo(5, 0, 3)).toBe(3)
    expect(clampTo(-5, 0, 3)).toBe(0)
    expect(clampTo(5)).toBe(5)
  })
})

describe('shown numbers', () => {
  it('rounds to the given places and never shows -0', () => {
    expect(roundTo(2.345, 2)).toBe(2.35)
    expect(Object.is(roundTo(-0.001, 1), 0)).toBe(true)
    expect(formatNumber(-0.001, 1)).toBe('0.0')
    expect(formatNumber(29.97, 2)).toBe('29.97')
    expect(formatNumber(7, 0)).toBe('7')
  })
})

describe('dragging', () => {
  it('moves one step per pixel from where the drag started', () => {
    expect(dragValue(10, 5, 1)).toBe(15)
    expect(dragValue(10, -4, 0.5)).toBe(8)
  })
  it('stops at the limits and rounds to the field', () => {
    expect(dragValue(95, 20, 1, undefined, 100)).toBe(100)
    expect(dragValue(0, -20, 1, 0)).toBe(0)
    expect(dragValue(0, 3, 0.1, -60, 12, 1)).toBe(0.3)
  })
})
