jest.mock('react-native', () => ({
  View: 'View', Text: 'Text', TextInput: 'TextInput',
  Pressable: 'Pressable', StyleSheet: { create: (s: unknown) => s }, Alert: { alert: jest.fn() },
}))
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(), NotificationFeedbackType: { Success: 'SUCCESS' },
}))
jest.mock('../lib/supabase', () => ({ supabase: { from: jest.fn() } }))
jest.mock('../lib/auth', () => ({ ensureUserRow: jest.fn() }))
jest.mock('../lib/theme', () => ({ colors: {}, fonts: {}, radii: {}, spacing: {} }))
jest.mock('../components/GlassCard', () => ({ GlassCard: 'GlassCard' }))

import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { ConfirmFoodCard } from '../components/ConfirmFoodCard'
import type { FoodResult } from '../lib/types'

const result = {
  name: 'Yogurt', calories: 120, protein: 10, carbs: 12, fats: 3, fiber: 0,
  source: 'barcode', confidence: 'high',
} as unknown as FoodResult

function card() {
  return React.createElement(ConfirmFoodCard, { result, inputMethod: 'barcode', onSaved: jest.fn(), onRetake: jest.fn() })
}

function proteinInput(r: TestRenderer.ReactTestRenderer) {
  return r.root.findAll(n => (n.type as unknown) === 'TextInput' && n.props.keyboardType === 'decimal-pad')[0]
}

describe('ConfirmFoodCard macro fields', () => {
  it('keeps "1." while typing a decimal', () => {
    let r!: TestRenderer.ReactTestRenderer
    act(() => { r = TestRenderer.create(card()) })
    act(() => { proteinInput(r).props.onChangeText('1.') })
    expect(proteinInput(r).props.value).toBe('1.')
    act(() => { proteinInput(r).props.onChangeText('1.5') })
    expect(proteinInput(r).props.value).toBe('1.5')
    act(() => { proteinInput(r).props.onBlur() })
    expect(proteinInput(r).props.value).toBe('1.5')
  })

  it('lets a field be cleared, showing 0 after leaving it', () => {
    let r!: TestRenderer.ReactTestRenderer
    act(() => { r = TestRenderer.create(card()) })
    act(() => { proteinInput(r).props.onChangeText('') })
    expect(proteinInput(r).props.value).toBe('')
    act(() => { proteinInput(r).props.onBlur() })
    expect(proteinInput(r).props.value).toBe('0')
  })
})
