import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import BookingForm from '../components/BookingForm.vue'
import { createBooking } from '../api/bookings.js'

vi.mock('../api/bookings.js', () => ({ createBooking: vi.fn() }))

describe('booking insurance', () => {
  it('submits the selected insurance and resets to no insurance', async () => {
    createBooking.mockResolvedValue({})
    const wrapper = mount(BookingForm)
    for (const [id, value] of Object.entries({
      name: 'Test',
      email: 'test@example.test',
      eventName: 'Event',
      pickupDate: '2027-01-01',
      eventDate: '2027-01-02',
      returnDate: '2027-01-03',
      navlightSet: 'Set1',
      insuranceOption: 'series',
    })) {
      await wrapper.get(`#${id}`).setValue(value)
    }
    expect(wrapper.text()).toContain('final insurance charge uses the number of competitors')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({ insuranceOption: 'series' }))
    expect(wrapper.get('#insuranceOption').element.value).toBe('none')
    expect(wrapper.emitted('booking-success')).toHaveLength(1)
  })
})
