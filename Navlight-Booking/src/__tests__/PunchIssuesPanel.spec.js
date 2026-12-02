import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import PunchIssuesPanel from '../components/PunchIssuesPanel.vue'
import * as api from '../api/bookings.js'

vi.mock('../api/bookings.js', () => ({
  createPunchIssue: vi.fn(),
  deletePunchIssue: vi.fn(),
  fetchPunchIssues: vi.fn(),
  updatePunchIssue: vi.fn(),
}))

const issues = [
  { id: 1, set: 'Set1', punch: '101', code: 'A10', issue: 'One', status: 'open', dateOpened: '2026-01-01' },
  { id: 2, set: 'Set1', punch: '102', code: 'A2', issue: 'Two', status: 'open', dateOpened: '2026-01-02' },
  { id: 3, set: 'Set2', punch: '103', issue: 'Three', status: 'open', dateOpened: '2026-01-03' },
]

async function mountPanel() {
  const wrapper = mount(PunchIssuesPanel, { props: { adminToken: 'token' } })
  await flushPromises()
  return wrapper
}

function buttonWithText(wrapper, text) {
  return wrapper.findAll('button').find((button) => button.text() === text)
}

function codeInput(wrapper) {
  return wrapper.findAll('.issue-form-grid label').find((label) => label.text().includes('Code')).get('input')
}

beforeEach(() => {
  vi.resetAllMocks()
  api.fetchPunchIssues.mockResolvedValue(issues)
})

describe('punch issue code', () => {
  it('sorts codes in both directions, including missing codes', async () => {
    const wrapper = await mountPanel()
    const codeSort = wrapper.findAll('th button').find((button) => button.text().startsWith('Code'))
    await codeSort.trigger('click')
    expect(wrapper.findAll('tbody tr').map((row) => row.findAll('td')[0].text())).toEqual(['3', '2', '1'])
    await codeSort.trigger('click')
    expect(wrapper.findAll('tbody tr').map((row) => row.findAll('td')[0].text())).toEqual(['1', '2', '3'])
  })

  it('adds, edits and copies the optional code', async () => {
    const wrapper = await mountPanel()
    await buttonWithText(wrapper, 'Add Issue').trigger('click')
    expect(codeInput(wrapper).element.value).toBe('')
    await codeInput(wrapper).setValue('ABC')
    await buttonWithText(wrapper, 'Save Issue').trigger('click')
    await flushPromises()
    expect(api.createPunchIssue).toHaveBeenCalledWith(expect.objectContaining({ code: 'ABC' }), 'token')

    const row = wrapper.findAll('tbody tr').find((entry) => entry.findAll('td')[0].text() === '1')
    await buttonWithText(row, 'Edit').trigger('click')
    expect(codeInput(wrapper).element.value).toBe('A10')
    await codeInput(wrapper).setValue('')
    await buttonWithText(wrapper, 'Save Issue').trigger('click')
    await flushPromises()
    expect(api.updatePunchIssue).toHaveBeenCalledWith(1, expect.objectContaining({ code: '' }), 'token')

    await buttonWithText(row, 'Copy').trigger('click')
    expect(codeInput(wrapper).element.value).toBe('A10')
  })
})
