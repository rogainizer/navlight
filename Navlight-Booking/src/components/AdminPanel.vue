<template>
  <div class="admin-wrap">
    <h2>Admin Panel</h2>
    <div v-if="!adminToken">
      <div class="dialog login-card">
        <h3>Admin Login</h3>
        <input type="password" v-model="adminPassword" placeholder="Enter admin password" @keyup.enter="login" />
        <div v-if="loginError" class="error">{{ loginError }}</div>
        <button @click="login">Login</button>
      </div>
    </div>
    <div v-else>
      <div v-if="actionError" class="error action-error">{{ actionError }}</div>
      <div v-if="actionSuccess" class="success action-success">{{ actionSuccess }}</div>
      <div class="admin-view-tabs">
        <button :class="['btn', adminView === 'bookings' ? '' : 'secondary']" @click="adminView = 'bookings'">Bookings</button>
        <button :class="['btn', adminView === 'issues' ? '' : 'secondary']" @click="adminView = 'issues'">Punch Issues</button>
        <button :class="['btn', adminView === 'trophies' ? '' : 'secondary']" @click="adminView = 'trophies'">NZ24 Trophies</button>
      </div>

      <template v-if="adminView === 'bookings'">
      <div v-if="bookings.length" class="table-wrap">
        <table class="bookings-table">
          <caption>Active bookings (booked or picked up) first</caption>
          <thead>
            <tr>
              <th scope="col">Event</th>
              <th scope="col">Name</th>
              <th scope="col">Dates</th>
              <th scope="col">Status and details</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="booking in sortedBookings" :key="booking.id">
              <td>
                <strong>{{ booking.eventName }}</strong><br>
                {{ booking.navlightSet }}<br>
                Estimated tags: {{ booking.estimatedNumberOfTags || 'Not set' }}<br>
                Insurance: {{ insuranceLabel(booking.insuranceOption) }}
              </td>
              <td>{{ booking.name }}</td>
              <td>
                Pickup: {{ formatDisplayDate(booking.pickupDate) }}<br>
                Event: {{ formatDisplayDate(booking.eventDate) }}<br>
                Return: {{ formatDisplayDate(booking.returnDate) }}
              </td>
              <td>
                <strong>{{ normalizeStatus(booking.status) }}</strong><br>
                <template v-if="normalizeStatus(booking.status) === 'pickedup'">
                  Picked up: {{ formatDisplayDate(booking.actualPickupDate) }}<br>
                  Missing punches: {{ booking.pickupMissingPunches?.join(', ') || 'None' }}<br>
                </template>
                <template v-if="normalizeStatus(booking.status) === 'returned'">
                  Returned: {{ formatDisplayDate(booking.actualReturnDate) }}<br>
                  Missing punches: {{ getNewReturnMissingPunches(booking).join(', ') || 'None' }}<br>
                  Lost punches: {{ booking.returnedLostPunches?.join(', ') || 'None' }}<br>
                  Competitors entered: {{ booking.competitorsEntered ?? 'Not set' }}<br>
                  Courier cost: ${{ formatCurrency(booking.courierCost) }}<br>
                  Invoice emailed: {{ formatDateTime(booking.invoiceSentAt) || 'Not sent' }}<br>
                </template>
                Comment: {{ getBookingComment(booking) || 'None' }}
              </td>
              <td>
                <div class="row-actions">
                  <button v-if="isBookedStatus(booking.status)" @click="startPickup(booking)" class="btn">Mark as Picked Up</button>
                  <button v-else-if="normalizeStatus(booking.status) === 'pickedup'" @click="startReturn(booking)" class="btn">Mark as Returned</button>
                  <button v-else-if="normalizeStatus(booking.status) === 'returned'" @click="openInvoicePreview(booking)" class="btn">Create Invoice</button>
                  <button @click="startEdit(booking)" class="btn secondary">Edit Booking</button>
                  <button @click="confirmDelete(booking)" class="btn danger">Delete Booking</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else>No bookings found.</div>

      <div v-if="showDeleteDialog" class="dialog delete-dialog">
        <h3>Delete Booking</h3>
        <p class="delete-copy">
          Are you sure you want to delete
          <strong>{{ pendingDeleteBooking?.eventName }}</strong>
          ({{ pendingDeleteBooking?.navlightSet }})?
        </p>
        <p class="delete-copy subtle">This action cannot be undone.</p>
        <div class="dialog-actions">
          <button @click="runDelete" class="btn danger">Yes, Delete</button>
          <button @click="cancelDelete" class="btn secondary">Cancel</button>
        </div>
      </div>

      <div v-if="showInvoiceDialog" class="dialog invoice-dialog">
        <h3>Invoice Preview</h3>

        <div v-if="invoicePreviewLoading">Loading invoice preview...</div>
        <div v-else-if="invoicePreviewError" class="error">{{ invoicePreviewError }}</div>
        <div v-else-if="invoicePreview">
          <p><strong>1. Event name:</strong> {{ invoicePreview.eventName }}</p>
          <p><strong>2. Event date:</strong> {{ invoicePreview.eventDateDisplay }}</p>
          <p>
            <strong>3. Usage charge:</strong>
            {{ invoicePreview.competitorsEntered }} × ${{ Number(invoicePreview.unitCharge).toFixed(2) }}
            = ${{ Number(invoicePreview.usageCharge).toFixed(2) }}
          </p>
          <p>
            <strong>4. Missing returned punches:</strong>
            {{ invoicePreview.newMissingPunches.length }} × ${{ Number(invoicePreview.missingPunchUnitCharge ?? 200).toFixed(2) }}
            = ${{ Number(invoicePreview.missingPunchCharge).toFixed(2) }}
          </p>
          <p>
            <strong>5. Courier cost:</strong>
            ${{ Number(invoicePreview.courierCost ?? 0).toFixed(2) }}
          </p>
          <p v-if="invoicePreview.insurance">
            <strong>Insurance ({{ invoicePreview.insurance.label }}):</strong>
            {{ invoicePreview.competitorsEntered }} competitors × ${{ Number(invoicePreview.insurance.unitCharge).toFixed(2) }},
            capped at ${{ Number(invoicePreview.insurance.cap).toFixed(2) }}
            = ${{ Number(invoicePreview.insurance.charge).toFixed(2) }}
          </p>
          <p><strong>Missing punches list:</strong> {{ invoicePreview.newMissingPunches.join(', ') || 'None' }}</p>
          <p><strong>Lost punches (not charged):</strong> {{ invoicePreview.returnedLostPunches?.join(', ') || 'None' }}</p>
          <p><strong>6. Total charge:</strong> ${{ Number(invoicePreview.totalCharge).toFixed(2) }}</p>
          <p>
            <strong>7. Payment instructions:</strong>
            Pay to account {{ invoicePreview.bankAccountName || 'Not configured' }}
            ({{ invoicePreview.bankAccountNumber || 'Not configured' }})
            with reference "{{ invoicePreview.paymentReference }}".
          </p>
        </div>

        <div class="dialog-actions">
          <button @click="downloadInvoicePdfFromPreview" class="btn secondary" :disabled="invoicePreviewLoading || !invoicePreview">Download PDF</button>
          <button @click="sendInvoiceFromPreview" class="btn" :disabled="invoicePreviewLoading || !invoicePreview">Send Invoice Email</button>
          <button @click="closeInvoicePreview" class="btn secondary">Cancel</button>
        </div>
      </div>

      <div v-if="showEditDialog" class="dialog edit-dialog">
        <h3>Edit Booking</h3>

        <div class="edit-dialog-grid">
          <div class="edit-field">
            <label>Name</label>
            <input v-model="editForm.name" />
          </div>

          <div class="edit-field">
            <label>Email</label>
            <input v-model="editForm.email" type="email" />
          </div>

          <div class="edit-field edit-field-span-2">
            <label>Navlight Event Name</label>
            <input v-model="editForm.eventName" />
          </div>

          <div class="edit-field">
            <label>Navlight Set</label>
            <select v-model="editForm.navlightSet" @change="overrideSetConflict = false">
              <option value="Set1">Set 1</option>
              <option value="Set2">Set 2</option>
            </select>
            <label v-if="editForm.navlightSet !== originalNavlightSet" class="override-option">
              <input type="checkbox" v-model="overrideSetConflict" />
              Allow this set change even if another booking overlaps
            </label>
          </div>

          <div class="edit-field">
            <label>Status</label>
            <select v-model="editForm.status">
              <option value="booked">booked</option>
              <option value="pickedup">pickedup</option>
              <option value="returned">returned</option>
            </select>
          </div>

          <div class="edit-field">
            <label>Pickup Date</label>
            <input v-model="editForm.pickupDate" type="date" />
          </div>

          <div class="edit-field">
            <label>Actual Pickup Date</label>
            <input v-model="editForm.actualPickupDate" type="date" />
          </div>

          <div class="edit-field">
            <label>Event Date</label>
            <input v-model="editForm.eventDate" type="date" />
          </div>

          <div class="edit-field">
            <label>Return Date</label>
            <input v-model="editForm.returnDate" type="date" />
          </div>

          <div class="edit-field">
            <label>Actual Return Date</label>
            <input v-model="editForm.actualReturnDate" type="date" />
          </div>

          <div class="edit-field">
            <label>Pickup Missing Punches (comma separated)</label>
            <input v-model="editForm.pickupMissingPunchesInput" placeholder="e.g. 45,64" />
          </div>

          <div class="edit-field">
            <label>Returned Lost Punches (comma separated)</label>
            <input v-model="editForm.returnedLostPunchesInput" placeholder="e.g. 11,22" />
          </div>

          <div class="edit-field">
            <label>Return Missing Punches (comma separated)</label>
            <input v-model="editForm.returnMissingPunchesInput" placeholder="e.g. 45,64" />
          </div>

          <div class="edit-field">
            <label>Estimated Number of Tags</label>
            <input v-model="editForm.estimatedNumberOfTags" placeholder="Optional estimate" />
          </div>

          <div class="edit-field">
            <label for="editInsuranceOption">Event Insurance</label>
            <select id="editInsuranceOption" v-model="editForm.insuranceOption">
              <option v-for="option in insuranceOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </div>

          <div class="edit-field">
            <label>Competitors Entered</label>
            <input type="number" min="0" step="1" v-model="editForm.competitorsEntered" placeholder="e.g. 120" />
            <small v-if="editForm.insuranceOption !== 'none'">This count is also used to calculate insurance.</small>
          </div>

          <div class="edit-field">
            <label>Courier Cost</label>
            <input type="number" min="0" step="0.01" v-model="editForm.courierCost" placeholder="e.g. 12.50" />
          </div>

          <div class="edit-field edit-field-span-2">
            <label>Comment</label>
            <input v-model="editForm.comment" placeholder="Optional comment" />
          </div>

          <div class="edit-field edit-field-span-2">
            <label>Invoice Emailed</label>
            <input :value="formatDateTime(editForm.invoiceSentAt) || 'Not sent'" readonly />
          </div>
        </div>

        <div v-if="editError" class="error">{{ editError }}</div>
        <div class="dialog-actions">
          <button @click="saveEdit" class="btn">Save</button>
          <button @click="cancelEdit" class="btn secondary">Cancel</button>
        </div>
      </div>

      <!-- Pickup Dialog -->
      <div v-if="showPickupDialog" class="dialog">
        <h3>Mark as Picked Up</h3>
        <label>Date of Pickup</label>
        <input type="date" v-model="pickupDate" />
        <label>Missing Punch Numbers (comma separated)
          <input v-model="pickupMissingPunches" placeholder="e.g. 101,102" />
        </label>
        <label>Comment
          <input v-model="comment" placeholder="Optional comment" />
        </label>
        <div class="dialog-actions">
          <button @click="confirmPickup" class="btn">Confirm</button>
          <button @click="cancelDialog" class="btn secondary">Cancel</button>
        </div>
      </div>

      <!-- Return Dialog -->
      <div v-if="showReturnDialog" class="dialog">
        <h3>Mark as Returned</h3>
        <label>Date of Return</label>
        <input type="date" v-model="returnDate" />
        <label>Number of Competitors Entered</label>
        <input type="number" min="0" step="1" v-model="competitorsEntered" placeholder="e.g. 120" />
        <small v-if="currentBooking?.insuranceOption && currentBooking.insuranceOption !== 'none'">This count is also used to calculate insurance.</small>
        <label>Courier Cost</label>
        <input type="number" min="0" step="0.01" v-model="courierCost" placeholder="e.g. 12.50" />
        <label>Missing Punch Numbers (comma separated)
          <input v-model="returnMissingPunches" placeholder="e.g. 101,102" />
        </label>
        <label>Lost Punch Numbers (comma separated)
          <input v-model="returnedLostPunches" placeholder="e.g. 11,22" />
        </label>
        <label>Comment
          <input v-model="comment" placeholder="Optional comment" />
        </label>
        <div class="dialog-actions">
          <button @click="confirmReturn" class="btn">Confirm</button>
          <button @click="cancelDialog" class="btn secondary">Cancel</button>
        </div>
      </div>
      </template>

      <PunchIssuesPanel v-else-if="adminView === 'issues'" :admin-token="adminToken" @session-expired="expireAdminSession" />
      <TrophyHoldersPanel v-else :admin-token="adminToken" @session-expired="expireAdminSession" />
    </div>
  </div>
</template>

<script setup>
import { computed, ref, onMounted } from 'vue'
import { fetchBookings, updateBooking, deleteBooking as apiDeleteBooking, adminLogin, sendInvoice, fetchInvoicePreview, fetchInvoicePdf } from '../api/bookings.js'
import PunchIssuesPanel from './PunchIssuesPanel.vue'
import TrophyHoldersPanel from './TrophyHoldersPanel.vue'
import { formatDisplayDate } from '../utils/dateFormat.js'
import { insuranceLabel, insuranceOptions } from '../utils/insurance.js'

const emit = defineEmits(['bookings-updated'])

const bookings = ref([])
const showPickupDialog = ref(false)
const showReturnDialog = ref(false)
const showEditDialog = ref(false)
const showDeleteDialog = ref(false)
const showInvoiceDialog = ref(false)
const pickupDate = ref('')
const pickupMissingPunches = ref('')
const returnDate = ref('')
const returnMissingPunches = ref('')
const returnedLostPunches = ref('')
const comment = ref('')
const competitorsEntered = ref('')
const courierCost = ref('0')
const editError = ref('')
const originalNavlightSet = ref('')
const overrideSetConflict = ref(false)
const editForm = ref({
  id: null,
  name: '',
  email: '',
  eventName: '',
  navlightSet: 'Set1',
  pickupDate: '',
  eventDate: '',
  returnDate: '',
  status: 'booked',
  actualPickupDate: '',
  pickupMissingPunchesInput: '',
  actualReturnDate: '',
  returnMissingPunchesInput: '',
  returnedLostPunchesInput: '',
  comment: '',
  competitorsEntered: '',
  courierCost: '0',
  insuranceOption: 'none',
  invoiceSentAt: '',
})
let currentBooking = null
const pendingDeleteBooking = ref(null)

const adminPassword = ref('')
const adminToken = ref('')
const adminView = ref('bookings')
const loginError = ref('')
const actionError = ref('')
const actionSuccess = ref('')
const invoicePreview = ref(null)
const invoicePreviewError = ref('')
const invoicePreviewLoading = ref(false)
const pendingInvoiceBooking = ref(null)

function normalizeStatus(status) {
  if (!status) return 'booked'
  return status.toLowerCase() === 'confirmed' ? 'booked' : status.toLowerCase()
}

function isBookedStatus(status) {
  const normalized = normalizeStatus(status)
  return normalized === 'booked'
}

const sortedBookings = computed(() => [...bookings.value].sort((a, b) => {
  const isActive = (booking) => ['booked', 'pickedup'].includes(normalizeStatus(booking.status))
  return Number(isActive(b)) - Number(isActive(a))
}))

function getNewReturnMissingPunches(booking) {
  const pickupMissing = Array.isArray(booking?.pickupMissingPunches)
    ? booking.pickupMissingPunches.map(String)
    : []
  const returnMissing = Array.isArray(booking?.returnMissingPunches)
    ? booking.returnMissingPunches.map(String)
    : []

  return returnMissing.filter((punch) => !pickupMissing.includes(punch))
}

function getBookingComment(booking) {
  return booking?.comment || ''
}

function formatDateTime(value) {
  if (!value) return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toLocaleString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function formatCurrency(value) {
  const amount = Number(value || 0)
  return Number.isFinite(amount) ? amount.toFixed(2) : '0.00'
}

function expireAdminSession() {
  adminToken.value = ''
  localStorage.removeItem('adminToken')
  bookings.value = []
  actionError.value = 'Your admin session expired. Please log in again.'
}

async function login() {
  loginError.value = ''
  try {
    const { token } = await adminLogin(adminPassword.value)
    adminToken.value = token
    adminView.value = 'bookings'
    await loadBookings()
  } catch (e) {
    loginError.value = e.message || 'Login failed'
  }
}

async function loadBookings() {
  bookings.value = await fetchBookings()
}

function handleAdminError(error, fallbackMessage) {
  const message = error?.message || fallbackMessage
  if (message.toLowerCase().includes('unauthorized')) {
    expireAdminSession()
    return
  }
  actionError.value = message
}

function clearActionMessages() {
  actionError.value = ''
  actionSuccess.value = ''
}

onMounted(() => {
  localStorage.removeItem('adminToken')
})

function startPickup(booking) {
  currentBooking = booking
  pickupDate.value = booking.pickupDate || ''
  pickupMissingPunches.value = Array.isArray(booking.pickupMissingPunches)
    ? booking.pickupMissingPunches.join(', ')
    : ''
  comment.value = getBookingComment(booking)
  showPickupDialog.value = true
}
function startReturn(booking) {
  currentBooking = booking
  returnDate.value = booking.returnDate || ''
  competitorsEntered.value = booking.competitorsEntered != null ? String(booking.competitorsEntered) : ''
  courierCost.value = booking.courierCost != null ? String(booking.courierCost) : '0'
  returnMissingPunches.value = Array.isArray(booking.returnMissingPunches)
    ? booking.returnMissingPunches.join(', ')
    : Array.isArray(booking.pickupMissingPunches)
      ? booking.pickupMissingPunches.join(', ')
      : ''
  returnedLostPunches.value = Array.isArray(booking.returnedLostPunches)
    ? booking.returnedLostPunches.join(', ')
    : ''
  comment.value = getBookingComment(booking)
  showReturnDialog.value = true
}

function startEdit(booking) {
  editError.value = ''
  originalNavlightSet.value = booking.navlightSet || 'Set1'
  overrideSetConflict.value = false
  editForm.value = {
    id: booking.id,
    name: booking.name || '',
    email: booking.email || '',
    eventName: booking.eventName || '',
    navlightSet: booking.navlightSet || 'Set1',
    pickupDate: booking.pickupDate || '',
    eventDate: booking.eventDate || '',
    returnDate: booking.returnDate || '',
    status: normalizeStatus(booking.status),
    actualPickupDate: booking.actualPickupDate || '',
    pickupMissingPunchesInput: Array.isArray(booking.pickupMissingPunches) ? booking.pickupMissingPunches.join(', ') : '',
    actualReturnDate: booking.actualReturnDate || '',
    returnMissingPunchesInput: Array.isArray(booking.returnMissingPunches) ? booking.returnMissingPunches.join(', ') : '',
    returnedLostPunchesInput: Array.isArray(booking.returnedLostPunches) ? booking.returnedLostPunches.join(', ') : '',
    comment: getBookingComment(booking),
    estimatedNumberOfTags: booking.estimatedNumberOfTags || '',
    insuranceOption: booking.insuranceOption || 'none',
    competitorsEntered: booking.competitorsEntered != null ? String(booking.competitorsEntered) : '',
    courierCost: booking.courierCost != null ? String(booking.courierCost) : '0',
    invoiceSentAt: booking.invoiceSentAt || '',
  }
  showEditDialog.value = true
}

function cancelEdit() {
  showEditDialog.value = false
  editError.value = ''
}

async function saveEdit() {
  editError.value = ''
  clearActionMessages()
  if (!editForm.value.id) return

  try {
    await updateBooking(editForm.value.id, {
      name: editForm.value.name,
      email: editForm.value.email,
      eventName: editForm.value.eventName,
      navlightSet: editForm.value.navlightSet,
      ...(editForm.value.navlightSet !== originalNavlightSet.value && overrideSetConflict.value
        ? { overrideSetConflict: true }
        : {}),
      pickupDate: editForm.value.pickupDate,
      eventDate: editForm.value.eventDate,
      returnDate: editForm.value.returnDate,
      status: editForm.value.status,
      actualPickupDate: editForm.value.actualPickupDate || undefined,
      pickupMissingPunches: editForm.value.pickupMissingPunchesInput
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
      actualReturnDate: editForm.value.actualReturnDate || undefined,
      returnMissingPunches: editForm.value.returnMissingPunchesInput
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
      returnedLostPunches: editForm.value.returnedLostPunchesInput
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
      comment: editForm.value.comment,
      estimatedNumberOfTags: editForm.value.estimatedNumberOfTags,
      insuranceOption: editForm.value.insuranceOption,
      competitorsEntered: editForm.value.competitorsEntered === '' ? undefined : Number(editForm.value.competitorsEntered),
      courierCost: editForm.value.courierCost === '' ? 0 : Number(editForm.value.courierCost),
    }, adminToken.value)

    await loadBookings()
    emit('bookings-updated')
    showEditDialog.value = false
  } catch (e) {
    const message = e?.message || 'Failed to update booking.'
    editError.value = message
    handleAdminError(e, 'Failed to update booking.')
  }
}

function cancelDialog() {
  showPickupDialog.value = false
  showReturnDialog.value = false
  comment.value = ''
  returnedLostPunches.value = ''
  courierCost.value = '0'
  currentBooking = null
}
async function confirmPickup() {
  if (!currentBooking) return
  clearActionMessages()
  try {
    await updateBooking(currentBooking.id, {
      status: 'pickedup',
      actualPickupDate: pickupDate.value,
      pickupMissingPunches: pickupMissingPunches.value.split(',').map(s => s.trim()).filter(Boolean),
      comment: comment.value,
    }, adminToken.value)
    await loadBookings()
    emit('bookings-updated')
    showPickupDialog.value = false
    currentBooking = null
  } catch (e) {
    handleAdminError(e, 'Failed to update pickup status.')
  }
}
async function confirmReturn() {
  if (!currentBooking) return
  clearActionMessages()
  try {
    await updateBooking(currentBooking.id, {
      status: 'returned',
      actualReturnDate: returnDate.value,
      competitorsEntered: competitorsEntered.value === '' ? undefined : Number(competitorsEntered.value),
      courierCost: courierCost.value === '' ? 0 : Number(courierCost.value),
      returnMissingPunches: returnMissingPunches.value.split(',').map(s => s.trim()).filter(Boolean),
      returnedLostPunches: returnedLostPunches.value.split(',').map(s => s.trim()).filter(Boolean),
      comment: comment.value,
    }, adminToken.value)
    await loadBookings()
    emit('bookings-updated')
    showReturnDialog.value = false
    currentBooking = null
  } catch (e) {
    handleAdminError(e, 'Failed to update return status.')
  }
}

function confirmDelete(booking) {
  pendingDeleteBooking.value = booking
  showDeleteDialog.value = true
}

function cancelDelete() {
  showDeleteDialog.value = false
  pendingDeleteBooking.value = null
}

async function runDelete() {
  if (!pendingDeleteBooking.value) return
  clearActionMessages()
  try {
    await apiDeleteBooking(pendingDeleteBooking.value.id, adminToken.value)
    await loadBookings()
    emit('bookings-updated')
    showDeleteDialog.value = false
    pendingDeleteBooking.value = null
  } catch (e) {
    handleAdminError(e, 'Failed to delete booking.')
  }
}

async function openInvoicePreview(booking) {
  clearActionMessages()
  invoicePreviewError.value = ''
  invoicePreview.value = null
  pendingInvoiceBooking.value = booking
  showInvoiceDialog.value = true
  invoicePreviewLoading.value = true

  try {
    const data = await fetchInvoicePreview(booking.id, adminToken.value)
    invoicePreview.value = data.invoice
  } catch (e) {
    invoicePreviewError.value = e?.message || 'Failed to load invoice preview.'
  } finally {
    invoicePreviewLoading.value = false
  }
}

function closeInvoicePreview() {
  showInvoiceDialog.value = false
  invoicePreview.value = null
  invoicePreviewError.value = ''
  invoicePreviewLoading.value = false
  pendingInvoiceBooking.value = null
}

async function sendInvoiceFromPreview() {
  if (!pendingInvoiceBooking.value) return

  clearActionMessages()
  try {
    await sendInvoice(pendingInvoiceBooking.value.id, adminToken.value)
    actionSuccess.value = `Invoice sent to ${pendingInvoiceBooking.value.email}`
    await loadBookings()
    emit('bookings-updated')
    closeInvoicePreview()
  } catch (e) {
    handleAdminError(e, 'Failed to create invoice.')
  }
}

async function downloadInvoicePdfFromPreview() {
  if (!pendingInvoiceBooking.value) return

  clearActionMessages()
  try {
    const blob = await fetchInvoicePdf(pendingInvoiceBooking.value.id, adminToken.value)
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    const safeEventName = String(pendingInvoiceBooking.value.eventName || 'invoice').replace(/[^a-zA-Z0-9-_]/g, '_')
    link.href = url
    link.download = `invoice-${safeEventName}.pdf`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(url)
  } catch (e) {
    handleAdminError(e, 'Failed to download invoice PDF.')
  }
}
</script>

<style scoped>
.admin-wrap h2 {
  margin: 0 0 14px;
  color: #1f2a44;
}

.table-wrap {
  overflow-x: auto;
}

.bookings-table {
  width: 100%;
  border-collapse: collapse;
}

.bookings-table caption {
  text-align: left;
  color: #64748b;
  font-size: 13px;
  padding-bottom: 8px;
}

.bookings-table th,
.bookings-table td {
  text-align: left;
  padding: 12px;
  border-bottom: 1px solid #e6eaf2;
  vertical-align: top;
}

.bookings-table th {
  color: #475569;
  font-size: 13px;
}

.row-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 200px;
}

.admin-view-tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}

input {
  border: 1px solid #d3dce8;
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 14px;
  background: #ffffff;
}

select {
  border: 1px solid #d3dce8;
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 14px;
  background: #ffffff;
}

select:focus {
  outline: none;
  border-color: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.15);
}

input:focus {
  outline: none;
  border-color: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.15);
}

.btn {
  border: none;
  border-radius: 10px;
  background: #1d4ed8;
  color: #fff;
  padding: 8px 12px;
  font-weight: 600;
  cursor: pointer;
}

.btn:hover {
  background: #1b45bf;
}

.btn.secondary {
  background: #e2e8f0;
  color: #0f172a;
}

.btn.secondary:hover {
  background: #cfd8e4;
}

.btn.danger {
  background: #c62828;
}

.btn.danger:hover {
  background: #ab1f1f;
}

.dialog {
  position: fixed;
  top: 28%;
  left: 50%;
  transform: translate(-50%, -28%);
  background: #fff;
  border: 1px solid #d8e0ed;
  border-radius: 12px;
  padding: 24px;
  z-index: 1000;
  box-shadow: 0 14px 28px rgba(15, 23, 42, 0.2);
  min-width: 360px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.edit-dialog {
  max-height: 80vh;
  overflow-y: auto;
  min-width: 720px;
}

.edit-dialog-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}

.edit-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.edit-field-span-2 {
  grid-column: span 2;
}

.override-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.override-option input {
  margin: 2px 0 0;
}

.delete-dialog {
  min-width: 420px;
}

.invoice-dialog {
  min-width: 520px;
  max-width: 620px;
}

.invoice-dialog p {
  margin: 0;
  color: #334155;
}

.delete-copy {
  margin: 0;
  color: #334155;
}

.delete-copy.subtle {
  color: #64748b;
  font-size: 13px;
}

.login-card {
  position: static;
  transform: none;
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.14);
  max-width: 420px;
}

.dialog h3 {
  margin: 0 0 4px;
  color: #1e293b;
}

label {
  font-size: 13px;
  font-weight: 600;
  color: #475569;
}

.dialog-actions {
  display: flex;
  gap: 8px;
  margin-top: 4px;
}

@media (max-width: 820px) {
  .edit-dialog {
    min-width: min(92vw, 460px);
  }

  .edit-dialog-grid {
    grid-template-columns: 1fr;
  }

  .edit-field-span-2 {
    grid-column: span 1;
  }
}

.error {
  color: #b42318;
  background: #feeceb;
  border: 1px solid #f7cac7;
  border-radius: 10px;
  padding: 8px 10px;
}

.success {
  color: #166534;
  background: #edfdf3;
  border: 1px solid #b7ebc6;
  border-radius: 10px;
  padding: 8px 10px;
}

.action-error {
  margin-bottom: 12px;
}

.action-success {
  margin-bottom: 12px;
}
</style>
