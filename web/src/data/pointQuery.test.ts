import { describe, expect, it } from 'vitest'
import { pickValue } from './pointQuery'

describe('pickValue', () => {
  it('takes the exact type and bedroom value when the tile has it', () => {
    expect(pickValue({ p_A2: 310, p_A: 280, p: 250 }, 'p', 'A2')).toEqual({ value: 310, exact: true })
  })

  it('uses the same type with any number of bedrooms when the split is missing, and says so', () => {
    expect(pickValue({ p_A: 280, p: 250 }, 'p', 'A2')).toEqual({ value: 280, exact: false })
  })

  it('uses all homes when only the bedroom count was asked for and it is missing', () => {
    expect(pickValue({ p: 250 }, 'p', '2')).toEqual({ value: 250, exact: false })
  })

  it('never widens a chosen type to all homes', () => {
    expect(pickValue({ p: 250 }, 'p', 'A')).toBeNull()
  })

  it('reads a metric without type or bedroom splits whatever was asked for', () => {
    expect(pickValue({ inc: 41_000 }, 'inc', 'A2')).toEqual({ value: 41_000, exact: true })
  })

  it('skips values that are not numbers', () => {
    expect(pickValue({ p_A2: '310', p_A: 280 }, 'p', 'A2')).toEqual({ value: 280, exact: false })
    expect(pickValue({ p_A: null }, 'p', 'A')).toBeNull()
  })
})
