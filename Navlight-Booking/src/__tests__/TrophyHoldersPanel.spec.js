import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import TrophyHoldersPanel from '../components/TrophyHoldersPanel.vue'
import * as api from '../api/bookings.js'

vi.mock('../api/bookings.js', () => ({
  fetchCompetitions: vi.fn(),
  deleteCompetition: vi.fn(),
  fetchTrophyEmailPreview: vi.fn(),
  sendTrophyEmails: vi.fn(),
  saveCompetition: vi.fn(),
  fetchTrophyHolders: vi.fn(),
  updateTrophyHolder: vi.fn(),
  updateTrophyStatus: vi.fn(),
}))

beforeEach(() => {
  vi.resetAllMocks()
  api.fetchCompetitions.mockResolvedValue([
    { year: 2026, competitionName: 'New event' },
    { year: 2025, competitionName: 'Old event' },
  ])
  api.fetchTrophyHolders.mockResolvedValue([
    { trophy: 'WJ', name: 'Old holder', email: '', phone: '', engraved: true, returned: false },
    { trophy: 'MJ', name: '', email: '', phone: '', engraved: false, returned: false },
  ])
})
afterEach(() => vi.restoreAllMocks())

describe('NZ24 trophy holders', () => {
  it('confirms deletion, preserves the list on failure, and removes only the chosen competition', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    const deleteButton = wrapper.get('button[aria-label="Delete competition 2025"]')
    await deleteButton.trigger('click')
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('2025 Old event'))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('all its trophy holder records'))
    expect(api.deleteCompetition).not.toHaveBeenCalled()
    api.deleteCompetition.mockRejectedValueOnce(new Error('Delete failed')).mockResolvedValueOnce()
    await deleteButton.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Delete failed')
    expect(wrapper.text()).toContain('Old event')
    await deleteButton.trigger('click')
    await flushPromises()
    expect(api.deleteCompetition).toHaveBeenLastCalledWith(2025, 'token')
    expect(wrapper.text()).not.toContain('Old event')
    expect(wrapper.text()).toContain('New event')
    expect(wrapper.text()).toContain('trophy holder records deleted')
    api.deleteCompetition.mockRejectedValueOnce(new Error('Unauthorized'))
    await wrapper.get('button[aria-label="Delete competition 2026"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('session-expired')).toHaveLength(1)
  })

  it('previews recipients, edits the message, and shows partial send results', async () => {
    const preview = {
      competitionName: 'Old event',
      recipients: [
        { email: 'holder@example.test', trophies: ['WJ', 'MJ'] },
        { email: 'other@example.test', trophies: ['XJ'] },
      ],
      skipped: [{ trophy: 'MO', reason: 'Missing email address' }],
    }
    api.fetchTrophyEmailPreview.mockResolvedValue(preview)
    api.sendTrophyEmails.mockResolvedValue({
      results: [
        { ...preview.recipients[0], status: 'accepted' },
        { ...preview.recipients[1], status: 'unconfirmed', error: 'Service unavailable' },
      ],
      skipped: preview.skipped,
    })
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    await wrapper.get('button[aria-label="Email holders for 2025"]').trigger('click')
    await flushPromises()
    expect(api.fetchTrophyEmailPreview).toHaveBeenCalledWith(2025, false, 'token')
    expect(api.sendTrophyEmails).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('holder@example.test (WJ, MJ)')
    expect(wrapper.text()).toContain('MO: Missing email address')
    const message = wrapper.get('textarea')
    expect(message.element.value).toContain('2025 Old event')
    expect(message.element.value).toContain('reimbursed')
    expect(message.element.value).toContain('treasurer@rogaine.org.nz')
    await message.setValue('Edited message')
    await wrapper.findAll('button').find((button) => button.text() === 'Send emails').trigger('click')
    await flushPromises()
    expect(api.sendTrophyEmails).toHaveBeenCalledWith(2025, 'Edited message', preview, false, 'token')
    expect(wrapper.text()).toContain('holder@example.test: Accepted')
    expect(wrapper.text()).toContain('other@example.test: Not confirmed - Service unavailable')
    expect(wrapper.text()).toContain('may still have been delivered')
    expect(wrapper.findAll('button').some((button) => button.text() === 'Send emails')).toBe(false)
  })

  it('updates the preview when excluding returned trophies without losing edits', async () => {
    const all = {
      competitionName: 'Old event',
      recipients: [{ email: 'holder@example.test', trophies: ['WJ', 'MJ'] }, { email: 'returned@example.test', trophies: ['OV'] }],
      skipped: [],
    }
    const filtered = {
      competitionName: 'Old event',
      recipients: [{ email: 'holder@example.test', trophies: ['MJ'] }],
      skipped: [{ trophy: 'WJ', reason: 'Trophy returned' }, { trophy: 'OV', reason: 'Trophy returned' }],
    }
    api.fetchTrophyEmailPreview.mockResolvedValueOnce(all).mockResolvedValueOnce(filtered).mockResolvedValueOnce(all).mockResolvedValueOnce(filtered)
    api.sendTrophyEmails.mockResolvedValue({ results: [{ ...filtered.recipients[0], status: 'accepted' }], skipped: filtered.skipped })
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    await wrapper.get('button[aria-label="Email holders for 2025"]').trigger('click')
    await flushPromises()
    await wrapper.get('textarea').setValue('My edited message')
    const checkbox = wrapper.get('input[type="checkbox"]')
    expect(checkbox.element.checked).toBe(false)
    await checkbox.setValue(true)
    await flushPromises()
    expect(api.fetchTrophyEmailPreview).toHaveBeenLastCalledWith(2025, true, 'token')
    expect(wrapper.text()).toContain('holder@example.test (MJ)')
    expect(wrapper.text()).not.toContain('returned@example.test')
    expect(wrapper.text()).toContain('WJ: Trophy returned')
    expect(wrapper.get('textarea').element.value).toBe('My edited message')
    await checkbox.setValue(false)
    await flushPromises()
    expect(api.fetchTrophyEmailPreview).toHaveBeenLastCalledWith(2025, false, 'token')
    expect(wrapper.text()).toContain('returned@example.test')
    expect(wrapper.get('textarea').element.value).toBe('My edited message')
    await checkbox.setValue(true)
    await flushPromises()
    await wrapper.findAll('button').find((button) => button.text() === 'Send emails').trigger('click')
    await flushPromises()
    expect(api.sendTrophyEmails).toHaveBeenCalledWith(2025, 'My edited message', filtered, true, 'token')
  })

  it('does not send a stale preview if refreshing the returned filter fails', async () => {
    const preview = { competitionName: 'Old event', recipients: [{ email: 'holder@example.test', trophies: ['WJ'] }], skipped: [] }
    api.fetchTrophyEmailPreview.mockResolvedValueOnce(preview).mockRejectedValueOnce(new Error('Preview failed')).mockResolvedValueOnce(preview)
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    await wrapper.get('button[aria-label="Email holders for 2025"]').trigger('click')
    await flushPromises()
    await wrapper.get('textarea').setValue('Draft')
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Preview failed')
    expect(wrapper.findAll('button').some((button) => button.text() === 'Send emails')).toBe(false)
    expect(api.sendTrophyEmails).not.toHaveBeenCalled()
    await wrapper.findAll('button').find((button) => button.text() === 'Retry loading recipients').trigger('click')
    await flushPromises()
    expect(api.fetchTrophyEmailPreview).toHaveBeenLastCalledWith(2025, true, 'token')
    expect(wrapper.get('textarea').element.value).toBe('Draft')
  })

  it('does not send without recipients and prevents blind retry after an uncertain error', async () => {
    api.fetchTrophyEmailPreview.mockResolvedValueOnce({ competitionName: 'Old event', recipients: [], skipped: [] })
      .mockResolvedValueOnce({ competitionName: 'Old event', recipients: [{ email: 'holder@example.test', trophies: ['WJ'] }], skipped: [] })
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    await wrapper.get('button[aria-label="Email holders for 2025"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('button').find((button) => button.text() === 'Send emails').element.disabled).toBe(true)
    await wrapper.findAll('button').find((button) => button.text() === 'Cancel').trigger('click')
    await wrapper.get('button[aria-label="Email holders for 2025"]').trigger('click')
    await flushPromises()
    api.sendTrophyEmails.mockRejectedValueOnce(new Error('Connection lost'))
    await wrapper.findAll('button').find((button) => button.text() === 'Send emails').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Sending may have started')
    expect(wrapper.findAll('button').some((button) => button.text() === 'Send emails')).toBe(false)
  })

  it('starts with competitions and shows only the selected year’s trophies', async () => {
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    expect(api.fetchCompetitions).toHaveBeenCalledWith('token')
    expect(api.fetchTrophyHolders).not.toHaveBeenCalled()
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    expect(wrapper.text()).toContain('Old event')
    expect(wrapper.text()).not.toContain('Old holder')
    await wrapper.get('button[aria-label="View trophies for 2025"]').trigger('click')
    await flushPromises()
    expect(api.fetchTrophyHolders).toHaveBeenCalledWith(2025, 'token')
    expect(wrapper.text()).toContain('2025 - Old event')
    expect(wrapper.text()).toContain('Old holder')
    await wrapper.get('button[aria-label="Edit WJ"]').trigger('click')
    const inputs = wrapper.findAll('form input')
    await inputs[0].setValue('Updated holder')
    await inputs[1].setValue('holder@example.com')
    await inputs[2].setValue('01234')
    api.updateTrophyHolder.mockResolvedValue({ trophy: 'WJ', name: 'Updated holder', email: 'holder@example.com', phone: '01234' })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.updateTrophyHolder).toHaveBeenCalledWith(2025, 'WJ', { name: 'Updated holder', email: 'holder@example.com', phone: '01234' }, 'token')
    expect(wrapper.text()).toContain('Updated holder')
    expect(wrapper.get('input[aria-label="Engraved WJ"]').element.checked).toBe(true)
    await wrapper.findAll('button').find((button) => button.text() === 'Back to competitions').trigger('click')
    expect(wrapper.text()).toContain('New event')
    expect(wrapper.text()).toContain('Old event')
  })

  it('saves status changes in the row and reverts a failed change', async () => {
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    await wrapper.get('button[aria-label="View trophies for 2025"]').trigger('click')
    await flushPromises()
    const engraved = wrapper.get('input[aria-label="Engraved WJ"]')
    const returned = wrapper.get('input[aria-label="Returned WJ"]')
    api.updateTrophyStatus.mockResolvedValueOnce({ trophy: 'WJ', engraved: false })
    await engraved.setValue(false)
    await flushPromises()
    expect(api.updateTrophyStatus).toHaveBeenCalledWith(2025, 'WJ', { engraved: false }, 'token')
    expect(engraved.element.checked).toBe(false)
    api.updateTrophyStatus.mockResolvedValueOnce({ trophy: 'WJ', returned: true })
    await returned.setValue(true)
    await flushPromises()
    expect(api.updateTrophyStatus).toHaveBeenLastCalledWith(2025, 'WJ', { returned: true }, 'token')
    expect(returned.element.checked).toBe(true)
    expect(wrapper.text()).toContain('Old holder')
    api.updateTrophyStatus.mockRejectedValueOnce(new Error('Update failed'))
    await returned.setValue(false)
    await flushPromises()
    expect(returned.element.checked).toBe(true)
    expect(wrapper.get('[role="alert"]').text()).toBe('Update failed')
  })

  it('adds and edits competitions without affecting other years', async () => {
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    await wrapper.findAll('button').find((button) => button.text() === 'Add competition').trigger('click')
    const inputs = wrapper.findAll('form input')
    await inputs[0].setValue('2027')
    await inputs[1].setValue('Another event')
    api.saveCompetition.mockResolvedValueOnce({ year: 2027, competitionName: 'Another event' })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.saveCompetition).toHaveBeenCalledWith(null, { year: 2027, competitionName: 'Another event' }, 'token')
    expect(wrapper.findAll('tbody tr').map((row) => row.find('th').text())).toEqual(['2027', '2026', '2025'])
    await wrapper.get('button[aria-label="Edit competition 2025"]').trigger('click')
    await wrapper.findAll('form input')[0].setValue('2024')
    api.saveCompetition.mockResolvedValueOnce({ year: 2024, competitionName: 'Old event' })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.saveCompetition).toHaveBeenLastCalledWith(2025, { year: 2024, competitionName: 'Old event' }, 'token')
    expect(wrapper.findAll('tbody tr').map((row) => row.find('th').text())).toEqual(['2027', '2026', '2024'])
  })

  it('surfaces errors and preserves unsaved input', async () => {
    api.fetchCompetitions.mockRejectedValueOnce(new Error('Load failed'))
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Load failed')
    await wrapper.findAll('button').find((button) => button.text() === 'Retry').trigger('click')
    await flushPromises()
    await wrapper.get('button[aria-label="View trophies for 2025"]').trigger('click')
    await flushPromises()
    await wrapper.get('button[aria-label="Edit MJ"]').trigger('click')
    await wrapper.findAll('form input')[0].setValue('Unsaved')
    api.updateTrophyHolder.mockRejectedValueOnce(new Error('Save failed'))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Save failed')
    expect(wrapper.findAll('form input')[0].element.value).toBe('Unsaved')
  })

  it('expires the admin session on unauthorized responses', async () => {
    api.fetchCompetitions.mockRejectedValueOnce(new Error('Unauthorized'))
    const wrapper = mount(TrophyHoldersPanel, { props: { adminToken: 'token' } })
    await flushPromises()
    expect(wrapper.emitted('session-expired')).toHaveLength(1)
  })
})
