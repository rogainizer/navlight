import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AdminPanel from '../components/AdminPanel.vue'
import * as api from '../api/bookings.js'

vi.mock('../api/bookings.js', () => ({
  adminLogin: vi.fn(),
  fetchBookings: vi.fn(),
  updateBooking: vi.fn(),
  deleteBooking: vi.fn(),
  sendInvoice: vi.fn(),
  fetchInvoicePreview: vi.fn(),
  fetchInvoicePdf: vi.fn(),
  fetchCompetitions: vi.fn(),
  deleteCompetition: vi.fn(),
  fetchTrophyEmailPreview: vi.fn(),
  sendTrophyEmails: vi.fn(),
  saveCompetition: vi.fn(),
  fetchTrophyHolders: vi.fn(),
  updateTrophyHolder: vi.fn(),
  updateTrophyStatus: vi.fn(),
}))

const booking = (id, eventName, status) => ({
  id,
  eventName,
  status,
  name: `Contact ${id}`,
  navlightSet: 'Set1',
  pickupDate: '2026-01-01',
  eventDate: '2026-01-02',
  returnDate: '2026-01-03',
})

async function login() {
  const wrapper = mount(AdminPanel)
  await wrapper.get('input[type="password"]').setValue('password')
  await wrapper.get('.login-card button').trigger('click')
  await flushPromises()
  return wrapper
}

function rowFor(wrapper, eventName) {
  return wrapper.findAll('tbody tr').find((row) => row.text().includes(eventName))
}

function buttonFor(row, text) {
  return row.findAll('button').find((button) => button.text() === text)
}

beforeEach(() => {
  vi.resetAllMocks()
  api.adminLogin.mockResolvedValue({ token: 'token' })
})

describe('admin bookings table', () => {
  it('opens the NZ24 trophy holders tab after login', async () => {
    api.fetchBookings.mockResolvedValue([])
    api.fetchCompetitions.mockResolvedValue([{ year: 2026, competitionName: 'NZ24' }])
    const wrapper = await login()
    await wrapper.findAll('.admin-view-tabs button').find((button) => button.text() === 'NZ24 Trophies').trigger('click')
    await flushPromises()
    expect(api.fetchCompetitions).toHaveBeenCalledWith('token')
    expect(wrapper.text()).toContain('NZ24')
    expect(wrapper.text()).toContain('2026')
  })

  it('shows active bookings first with status-specific details and actions', async () => {
    api.fetchBookings.mockResolvedValue([
      { ...booking(1, 'Returned event', 'returned'), returnMissingPunches: ['10', '20'], pickupMissingPunches: ['10'], returnedLostPunches: ['30'], competitorsEntered: 0, courierCost: 12.5 },
      booking(2, 'Booked event', 'confirmed'),
      { ...booking(3, 'Picked up event', 'pickedup'), actualPickupDate: '2026-01-01', pickupMissingPunches: ['10'], comment: 'Pickup note' },
      booking(4, 'Another returned event', 'returned'),
      booking(5, 'Default status event', null),
    ])
    const wrapper = await login()
    const rows = wrapper.findAll('tbody tr')
    expect(rows.map((row) => row.find('strong').text())).toEqual([
      'Booked event', 'Picked up event', 'Default status event', 'Returned event', 'Another returned event',
    ])
    expect(buttonFor(rows[0], 'Mark as Picked Up')).toBeTruthy()
    expect(buttonFor(rows[1], 'Mark as Returned')).toBeTruthy()
    expect(rows[1].text()).toContain('Pickup note')
    expect(rows[3].text()).toContain('Missing punches: 20')
    expect(rows[3].text()).toContain('Lost punches: 30')
    expect(rows[3].text()).toContain('Competitors entered: 0')
    expect(rows[3].text()).toContain('Courier cost: $12.50')
    expect(buttonFor(rows[3], 'Create Invoice')).toBeTruthy()
    expect(rows.every((row) => buttonFor(row, 'Edit Booking') && buttonFor(row, 'Delete Booking'))).toBe(true)
  })

  it('opens actions for the selected row and reorders bookings after return', async () => {
    const pickedUp = booking(1, 'Picked up event', 'pickedup')
    const booked = booking(2, 'Booked event', 'booked')
    api.fetchBookings.mockResolvedValueOnce([pickedUp, booked])
      .mockResolvedValueOnce([{ ...pickedUp, status: 'returned' }, booked])
    api.updateBooking.mockResolvedValue({})
    api.fetchInvoicePreview.mockResolvedValue({ invoice: null })
    const wrapper = await login()

    await buttonFor(rowFor(wrapper, 'Picked up event'), 'Mark as Returned').trigger('click')
    await wrapper.findAll('.dialog-actions button').find((button) => button.text() === 'Confirm').trigger('click')
    await flushPromises()
    expect(api.updateBooking).toHaveBeenCalledWith(1, expect.objectContaining({ status: 'returned' }), 'token')
    expect(wrapper.findAll('tbody tr').map((row) => row.find('strong').text())).toEqual(['Booked event', 'Picked up event'])

    await buttonFor(rowFor(wrapper, 'Picked up event'), 'Create Invoice').trigger('click')
    await flushPromises()
    expect(api.fetchInvoicePreview).toHaveBeenCalledWith(1, 'token')
    await wrapper.findAll('.invoice-dialog button').find((button) => button.text() === 'Cancel').trigger('click')

    await buttonFor(rowFor(wrapper, 'Booked event'), 'Edit Booking').trigger('click')
    expect(wrapper.get('.edit-dialog input').element.value).toBe('Contact 2')
    await wrapper.findAll('.edit-dialog button').find((button) => button.text() === 'Cancel').trigger('click')
    await buttonFor(rowFor(wrapper, 'Picked up event'), 'Delete Booking').trigger('click')
    expect(wrapper.get('.delete-dialog').text()).toContain('Picked up event')
  })

  it('passes the selected booking to pickup and delete actions', async () => {
    api.fetchBookings.mockResolvedValueOnce([booking(1, 'Booked event', 'booked')])
      .mockResolvedValueOnce([booking(1, 'Booked event', 'pickedup')])
      .mockResolvedValueOnce([])
    api.updateBooking.mockResolvedValue({})
    api.deleteBooking.mockResolvedValue()
    const wrapper = await login()

    await buttonFor(rowFor(wrapper, 'Booked event'), 'Mark as Picked Up').trigger('click')
    await wrapper.findAll('.dialog-actions button').find((button) => button.text() === 'Confirm').trigger('click')
    await flushPromises()
    expect(api.updateBooking).toHaveBeenCalledWith(1, expect.objectContaining({ status: 'pickedup' }), 'token')

    await buttonFor(rowFor(wrapper, 'Booked event'), 'Delete Booking').trigger('click')
    await wrapper.findAll('.delete-dialog button').find((button) => button.text() === 'Yes, Delete').trigger('click')
    await flushPromises()
    expect(api.deleteBooking).toHaveBeenCalledWith(1, 'token')
  })

  it('only sends the overlap override when explicitly selected for a set change', async () => {
    api.fetchBookings.mockResolvedValueOnce([booking(1, 'Booked event', 'booked')])
      .mockResolvedValueOnce([{ ...booking(1, 'Booked event', 'booked'), navlightSet: 'Set2' }])
    api.updateBooking.mockRejectedValueOnce(new Error('Navlight set is already booked for these dates.'))
      .mockResolvedValueOnce({})
    const wrapper = await login()

    await buttonFor(rowFor(wrapper, 'Booked event'), 'Edit Booking').trigger('click')
    expect(wrapper.find('.override-option').exists()).toBe(false)
    await wrapper.findAll('.edit-dialog select')[0].setValue('Set2')
    expect(wrapper.get('.override-option input').element.checked).toBe(false)
    await wrapper.findAll('.edit-dialog button').find((button) => button.text() === 'Save').trigger('click')
    await flushPromises()
    expect(api.updateBooking.mock.calls[0][1]).not.toHaveProperty('overrideSetConflict')
    expect(wrapper.get('.edit-dialog .error').text()).toContain('already booked')

    await wrapper.get('.override-option input').setValue(true)
    await wrapper.findAll('.edit-dialog select')[0].setValue('Set1')
    await wrapper.findAll('.edit-dialog select')[0].setValue('Set2')
    expect(wrapper.get('.override-option input').element.checked).toBe(false)
    await wrapper.get('.override-option input').setValue(true)
    await wrapper.findAll('.edit-dialog button').find((button) => button.text() === 'Save').trigger('click')
    await flushPromises()
    expect(api.updateBooking.mock.calls[1][1]).toMatchObject({ navlightSet: 'Set2', overrideSetConflict: true })
    expect(wrapper.find('.edit-dialog').exists()).toBe(false)

    await buttonFor(rowFor(wrapper, 'Booked event'), 'Edit Booking').trigger('click')
    await wrapper.findAll('.edit-dialog select')[0].setValue('Set1')
    expect(wrapper.get('.override-option input').element.checked).toBe(false)
  })

  it('edits insurance and displays the charge in the invoice preview', async () => {
    api.fetchBookings.mockResolvedValue([booking(1, 'Event', 'returned')])
    api.updateBooking.mockResolvedValue({})
    api.fetchInvoicePreview.mockResolvedValue({ invoice: {
      eventName: 'Event', competitorsEntered: 150, unitCharge: 2, usageCharge: 300,
      newMissingPunches: [], missingPunchCharge: 0, courierCost: 0, totalCharge: 550,
      insurance: { label: 'Series event up to 3 hours', unitCharge: 2, cap: 250, charge: 250 },
    } })
    const wrapper = await login()
    await buttonFor(rowFor(wrapper, 'Event'), 'Edit Booking').trigger('click')
    expect(wrapper.get('#editInsuranceOption').element.value).toBe('none')
    await wrapper.get('#editInsuranceOption').setValue('series')
    await wrapper.findAll('.edit-dialog button').find((button) => button.text() === 'Save').trigger('click')
    await flushPromises()
    expect(api.updateBooking).toHaveBeenCalledWith(1, expect.objectContaining({ insuranceOption: 'series' }), 'token')
    await buttonFor(rowFor(wrapper, 'Event'), 'Create Invoice').trigger('click')
    await flushPromises()
    expect(wrapper.get('.invoice-dialog').text()).toContain('Series event up to 3 hours')
    expect(wrapper.get('.invoice-dialog').text()).toContain('capped at $250.00 = $250.00')
  })
})
