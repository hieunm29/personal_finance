import { describe, expect, test } from 'bun:test'
import type { CategoryGroup, CategoryWithGroup } from '@pf/shared'
import { initialGroupId, nextSelected } from './categoryEditor'

const group = (id: string) => ({ id, name: id }) as CategoryGroup
const category = (id: string, groupId: string, type = 'expense', isVisible = true) => ({ id, name: id, groupId, type, isVisible }) as CategoryWithGroup

const food = category('food', 'an-uong')
const game = category('game', 'giai-tri')
const hidden = category('hidden', 'an-uong', 'expense', false)
const salary = category('salary', 'luong', 'income')
const all = [hidden, food, game, salary]

describe('category editor (A9)', () => {
  test('creating starts without a category, whatever was selected', () => {
    expect(nextSelected('create', null, all, 'expense')).toBeNull()
    expect(nextSelected('create', food, all, 'expense')).toBeNull()
  })

  test('editing keeps the selected category, refreshed from the list', () => {
    const renamed = { ...game, name: 'Game mới' }
    expect(nextSelected('edit', game, [food, renamed], 'expense')).toBe(renamed)
  })

  test('editing falls back to the first visible category of the tab', () => {
    expect(nextSelected('edit', null, all, 'expense')).toBe(food)
    expect(nextSelected('edit', food, all, 'income')).toBe(salary)
    expect(nextSelected('edit', { ...food, id: 'deleted' }, all, 'expense')).toBe(food)
    expect(nextSelected('edit', null, [], 'expense')).toBeNull()
  })

  const groups = [group('an-uong'), group('giai-tri')]
  test('a new category goes into the group whose button was pressed', () => {
    expect(initialGroupId(groups, null, 'giai-tri')).toBe('giai-tri')
  })
  test('without a group, or with a group of the other tab, it goes into the first one shown', () => {
    expect(initialGroupId(groups, null, undefined)).toBe('an-uong')
    expect(initialGroupId(groups, null, 'luong')).toBe('an-uong')
    expect(initialGroupId([], null, 'luong')).toBe('')
  })
  test('an existing category keeps its own group', () => {
    expect(initialGroupId(groups, game, 'an-uong')).toBe('giai-tri')
  })
})
