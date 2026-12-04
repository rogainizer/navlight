<template>
  <section class="trophies">
    <h3>NZ24 Trophy Holders</h3>
    <div v-if="errorMessage" class="error" role="alert">{{ errorMessage }}</div>
    <div v-if="successMessage" class="success" role="status">{{ successMessage }}</div>

    <template v-if="!selectedCompetition">
      <p>Choose a competition to view or update its trophy holders.</p>
      <div><button class="btn" type="button" :disabled="saving || loading || showCompetitionForm || !!emailCompetition" @click="startCompetition()">Add competition</button></div>
      <form v-if="showCompetitionForm" class="editor" @submit.prevent="saveCompetitionForm">
        <h4>{{ editingYear === null ? 'Add competition' : 'Edit competition' }}</h4>
        <div class="fields">
          <label>Year <input v-model.number="competitionForm.year" type="number" min="1000" max="9999" step="1" required /></label>
          <label>Competition name <input v-model="competitionForm.competitionName" maxlength="255" required /></label>
        </div>
        <div class="actions">
          <button class="btn" type="submit" :disabled="saving">{{ saving ? 'Saving...' : 'Save competition' }}</button>
          <button class="btn secondary" type="button" :disabled="saving" @click="showCompetitionForm = false">Cancel</button>
        </div>
      </form>

      <section v-if="emailCompetition" class="editor" aria-label="Email trophy holders">
        <h4>Email trophy holders - {{ emailCompetition.year }} {{ emailPreview?.competitionName || emailCompetition.competitionName }}</h4>
        <label class="email-option"><input v-model="emailExcludeReturned" type="checkbox" :disabled="saving || emailLoading || emailAttempted" @change="loadEmailPreview" /> Exclude returned trophies</label>
        <p v-if="emailLoading">Loading recipients...</p>
        <template v-else-if="emailPreview">
          <p>Each distinct address receives a separate email. Configured email CC recipients also receive each message.</p>
          <p v-if="emailExcludeReturned">An address is included if at least one of its trophies has not been returned.</p>
          <p><strong>Subject:</strong> NZ24 trophy engraving: {{ emailCompetition.year }} {{ emailPreview.competitionName }}</p>
          <p v-if="!emailPreview.recipients.length">No eligible holders have a valid email address.</p>
          <ul v-else>
            <li v-for="recipient in emailPreview.recipients" :key="recipient.email">{{ recipient.email }} ({{ recipient.trophies.join(', ') }})</li>
          </ul>
          <div v-if="(emailResults?.skipped || emailPreview.skipped).length">
            <strong>Excluded trophies:</strong>
            <ul><li v-for="entry in (emailResults?.skipped || emailPreview.skipped)" :key="entry.trophy">{{ entry.trophy }}: {{ entry.reason }}</li></ul>
          </div>
          <label>Message
            <textarea v-model="emailMessage" rows="8" maxlength="20000" :disabled="emailAttempted || saving"></textarea>
          </label>
          <div v-if="emailResults">
            <p>Accepted by the email service (delivery is not guaranteed): {{ emailResults.results.filter((result) => result.status === 'accepted').length }}.</p>
            <ul>
              <li v-for="result in emailResults.results" :key="result.email">
                {{ result.email }}: {{ result.status === 'accepted' ? 'Accepted' : `Not confirmed - ${result.error}` }}
              </li>
            </ul>
            <p v-if="emailResults.results.some((result) => result.status !== 'accepted')">Check unconfirmed messages before sending again; they may still have been delivered.</p>
          </div>
        </template>
        <div class="actions">
          <button v-if="emailPreview && !emailAttempted" class="btn" type="button" :disabled="saving || !emailPreview.recipients.length || !emailMessage.trim()" @click="sendEmails">{{ saving ? 'Sending...' : 'Send emails' }}</button>
          <button v-if="!emailPreview && !emailLoading && !emailAttempted" class="btn secondary" type="button" @click="loadEmailPreview">Retry loading recipients</button>
          <button class="btn secondary" type="button" :disabled="saving || emailLoading" @click="closeEmail">{{ emailAttempted ? 'Close' : 'Cancel' }}</button>
        </div>
      </section>

      <div v-if="loading">Loading competitions...</div>
      <div v-else-if="loadFailed"><button class="btn secondary" type="button" @click="loadCompetitions">Retry</button></div>
      <div v-else-if="!competitions.length">No competitions recorded.</div>
      <div v-else class="table-wrap">
        <table>
          <thead><tr><th scope="col">Year</th><th scope="col">Competition</th><th scope="col">Actions</th></tr></thead>
          <tbody>
            <tr v-for="competition in competitions" :key="competition.year">
              <th scope="row">{{ competition.year }}</th>
              <td>{{ competition.competitionName }}</td>
              <td class="row-actions">
                <button class="btn" type="button" :disabled="saving || showCompetitionForm || !!emailCompetition" :aria-label="`View trophies for ${competition.year}`" @click="openCompetition(competition)">View trophies</button>
                <button class="btn secondary" type="button" :disabled="saving || showCompetitionForm || !!emailCompetition" :aria-label="`Edit competition ${competition.year}`" @click="startCompetition(competition)">Edit</button>
                <button class="btn secondary" type="button" :disabled="saving || showCompetitionForm || !!emailCompetition" :aria-label="`Email holders for ${competition.year}`" @click="startEmail(competition)">Email holders</button>
                <button class="btn danger" type="button" :disabled="saving || showCompetitionForm || !!emailCompetition" :aria-label="`Delete competition ${competition.year}`" @click="removeCompetition(competition)">Delete</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-else>
      <div><button class="btn secondary" type="button" :disabled="saving || loading || !!editingTrophy" @click="backToCompetitions">Back to competitions</button></div>
      <h4>{{ selectedCompetition.year }} - {{ selectedCompetition.competitionName }}</h4>
      <p>Leave unknown contact details blank. Engraved and returned changes save immediately.</p>
      <form v-if="editingTrophy" class="editor" @submit.prevent="saveHolder">
        <h4>Edit {{ editingTrophy }} holder</h4>
        <div class="fields">
          <label>Holder name <input v-model="holderForm.name" maxlength="255" /></label>
          <label>Email <input v-model="holderForm.email" type="email" maxlength="255" /></label>
          <label>Phone <input v-model="holderForm.phone" type="tel" maxlength="64" /></label>
        </div>
        <div class="actions">
          <button class="btn" type="submit" :disabled="saving">{{ saving ? 'Saving...' : 'Save holder' }}</button>
          <button class="btn secondary" type="button" :disabled="saving" @click="editingTrophy = ''">Cancel</button>
        </div>
      </form>
      <div v-if="loading">Loading trophy holders...</div>
      <div v-else-if="loadFailed"><button class="btn secondary" type="button" @click="loadHolders">Retry</button></div>
      <div v-else class="table-wrap">
        <table>
          <thead><tr><th scope="col">Trophy</th><th scope="col">Holder</th><th scope="col">Email</th><th scope="col">Phone</th><th scope="col">Engraved</th><th scope="col">Returned</th><th scope="col">Action</th></tr></thead>
          <tbody>
            <tr v-for="holder in holders" :key="holder.trophy">
              <th scope="row">{{ holder.trophy }}</th>
              <td>{{ holder.name || 'Not recorded' }}</td>
              <td>{{ holder.email || 'Not recorded' }}</td>
              <td>{{ holder.phone || 'Not recorded' }}</td>
              <td><input type="checkbox" :checked="holder.engraved" :disabled="saving || !!editingTrophy" :aria-label="`Engraved ${holder.trophy}`" @change="saveStatus(holder, 'engraved', $event)" /></td>
              <td><input type="checkbox" :checked="holder.returned" :disabled="saving || !!editingTrophy" :aria-label="`Returned ${holder.trophy}`" @change="saveStatus(holder, 'returned', $event)" /></td>
              <td><button class="btn secondary" type="button" :disabled="saving || !!editingTrophy" :aria-label="`Edit ${holder.trophy}`" @click="startHolder(holder)">Edit</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<script setup>
import { ref, watch } from 'vue'
import { deleteCompetition, fetchCompetitions, fetchTrophyEmailPreview, fetchTrophyHolders, saveCompetition, sendTrophyEmails, updateTrophyHolder, updateTrophyStatus } from '../api/bookings.js'

const props = defineProps({ adminToken: { type: String, required: true } })
const emit = defineEmits(['session-expired'])
const competitions = ref([])
const selectedCompetition = ref(null)
const holders = ref([])
const loading = ref(false)
const loadFailed = ref(false)
const saving = ref(false)
const showCompetitionForm = ref(false)
const editingYear = ref(null)
const competitionForm = ref({ year: new Date().getFullYear(), competitionName: '' })
const editingTrophy = ref('')
const holderForm = ref({ name: '', email: '', phone: '' })
const errorMessage = ref('')
const successMessage = ref('')
const emailCompetition = ref(null)
const emailPreview = ref(null)
const emailMessage = ref('')
const emailLoading = ref(false)
const emailAttempted = ref(false)
const emailResults = ref(null)
const emailExcludeReturned = ref(false)
const emailDraftCompetitionName = ref(null)

function handleError(error, fallback) {
  const message = error?.message || fallback
  if (message.toLowerCase().includes('unauthorized')) emit('session-expired')
  else errorMessage.value = message
}

async function loadCompetitions() {
  loading.value = true
  loadFailed.value = false
  errorMessage.value = ''
  try {
    competitions.value = await fetchCompetitions(props.adminToken)
  } catch (error) {
    loadFailed.value = true
    handleError(error, 'Failed to fetch competitions.')
  } finally {
    loading.value = false
  }
}

function startCompetition(competition = null) {
  errorMessage.value = ''
  successMessage.value = ''
  editingYear.value = competition?.year ?? null
  competitionForm.value = competition ? { ...competition } : { year: new Date().getFullYear(), competitionName: '' }
  showCompetitionForm.value = true
}

function startEmail(competition) {
  errorMessage.value = ''
  successMessage.value = ''
  emailCompetition.value = competition
  emailPreview.value = null
  emailResults.value = null
  emailAttempted.value = false
  emailExcludeReturned.value = false
  emailDraftCompetitionName.value = null
  emailMessage.value = ''
  loadEmailPreview()
}

async function loadEmailPreview() {
  emailPreview.value = null
  emailLoading.value = true
  errorMessage.value = ''
  try {
    const preview = await fetchTrophyEmailPreview(emailCompetition.value.year, emailExcludeReturned.value, props.adminToken)
    if (emailDraftCompetitionName.value !== null && emailDraftCompetitionName.value !== preview.competitionName) {
      throw new Error('Competition name changed. Close this message and reopen it to review the updated details.')
    }
    if (emailDraftCompetitionName.value === null) {
      emailDraftCompetitionName.value = preview.competitionName
      emailMessage.value = [
        'Congratulations on your win at the NZ24 event.',
        '',
        `As the holder of the trophy, could you please arrange to have it engraved with the event year and name (${emailCompetition.value.year} ${preview.competitionName}), as well as the names of the competitors.`,
        '',
        'If you would like to be reimbursed, please send a copy of the receipt and your bank account details to treasurer@rogaine.org.nz.',
      ].join('\n')
    }
    emailPreview.value = preview
  } catch (error) {
    handleError(error, 'Failed to load email recipients.')
  } finally {
    emailLoading.value = false
  }
}

function closeEmail() {
  emailCompetition.value = null
  emailPreview.value = null
  emailResults.value = null
  emailMessage.value = ''
  errorMessage.value = ''
}

async function sendEmails() {
  saving.value = true
  emailAttempted.value = true
  errorMessage.value = ''
  try {
    emailResults.value = await sendTrophyEmails(emailCompetition.value.year, emailMessage.value, emailPreview.value, emailExcludeReturned.value, props.adminToken)
  } catch (error) {
    handleError(error, 'Failed to send trophy emails.')
    if (errorMessage.value) errorMessage.value += ' Sending may have started; check before trying again.'
  } finally {
    saving.value = false
  }
}

async function saveCompetitionForm() {
  saving.value = true
  errorMessage.value = ''
  successMessage.value = ''
  try {
    const updated = await saveCompetition(editingYear.value, competitionForm.value, props.adminToken)
    competitions.value = competitions.value.filter((competition) => competition.year !== editingYear.value)
      .concat(updated).sort((left, right) => right.year - left.year)
    showCompetitionForm.value = false
    successMessage.value = 'Competition saved.'
  } catch (error) {
    handleError(error, 'Failed to save competition.')
  } finally {
    saving.value = false
  }
}

async function removeCompetition(competition) {
  if (!window.confirm(`Delete ${competition.year} ${competition.competitionName} and all its trophy holder records? This cannot be undone.`)) return

  saving.value = true
  errorMessage.value = ''
  successMessage.value = ''
  try {
    await deleteCompetition(competition.year, props.adminToken)
    competitions.value = competitions.value.filter((entry) => entry.year !== competition.year)
    successMessage.value = 'Competition and its trophy holder records deleted.'
  } catch (error) {
    handleError(error, 'Failed to delete competition.')
  } finally {
    saving.value = false
  }
}

async function loadHolders() {
  loading.value = true
  loadFailed.value = false
  errorMessage.value = ''
  try {
    holders.value = await fetchTrophyHolders(selectedCompetition.value.year, props.adminToken)
  } catch (error) {
    loadFailed.value = true
    handleError(error, 'Failed to fetch trophy holders.')
  } finally {
    loading.value = false
  }
}

function openCompetition(competition) {
  showCompetitionForm.value = false
  selectedCompetition.value = competition
  holders.value = []
  successMessage.value = ''
  loadHolders()
}

function backToCompetitions() {
  selectedCompetition.value = null
  editingTrophy.value = ''
  errorMessage.value = ''
  successMessage.value = ''
  emailCompetition.value = null
  emailPreview.value = null
  emailMessage.value = ''
  emailResults.value = null
  loadFailed.value = false
}

function startHolder(holder) {
  errorMessage.value = ''
  successMessage.value = ''
  editingTrophy.value = holder.trophy
  holderForm.value = { name: holder.name, email: holder.email, phone: holder.phone }
}

async function saveHolder() {
  saving.value = true
  errorMessage.value = ''
  successMessage.value = ''
  try {
    const updated = await updateTrophyHolder(selectedCompetition.value.year, editingTrophy.value, holderForm.value, props.adminToken)
    holders.value = holders.value.map((holder) => holder.trophy === updated.trophy ? { ...holder, ...updated } : holder)
    editingTrophy.value = ''
    successMessage.value = 'Trophy holder saved.'
  } catch (error) {
    handleError(error, 'Failed to save trophy holder.')
  } finally {
    saving.value = false
  }
}

async function saveStatus(holder, field, event) {
  const checkbox = event.target
  const value = checkbox.checked
  saving.value = true
  errorMessage.value = ''
  successMessage.value = ''
  try {
    const updated = await updateTrophyStatus(selectedCompetition.value.year, holder.trophy, { [field]: value }, props.adminToken)
    holders.value = holders.value.map((entry) => entry.trophy === updated.trophy ? { ...entry, ...updated } : entry)
    successMessage.value = 'Trophy status saved.'
  } catch (error) {
    checkbox.checked = holder[field]
    handleError(error, 'Failed to update trophy status.')
  } finally {
    saving.value = false
  }
}

watch(() => props.adminToken, (token) => {
  if (token) loadCompetitions()
  else {
    competitions.value = []
    selectedCompetition.value = null
    holders.value = []
    showCompetitionForm.value = false
    editingTrophy.value = ''
    errorMessage.value = ''
    successMessage.value = ''
  }
}, { immediate: true })
</script>

<style scoped>
.trophies { display: flex; flex-direction: column; gap: 12px; }
h3, h4, p { margin: 0; }
h3, h4 { color: #1f2a44; }
p { color: #64748b; }
.editor { border: 1px solid #e3e8f2; border-radius: 12px; background: #fbfcff; padding: 16px; }
.fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; font-weight: 600; color: #475569; }
input, textarea { border: 1px solid #d3dce8; border-radius: 10px; padding: 10px 12px; font: inherit; }
textarea { width: 100%; box-sizing: border-box; resize: vertical; }
.editor p { margin-top: 12px; }
.email-option { flex-direction: row; align-items: center; margin-top: 12px; }
.actions, .row-actions { display: flex; gap: 8px; }
.actions { margin-top: 14px; }
.btn { border: 0; border-radius: 10px; background: #1d4ed8; color: #fff; padding: 8px 12px; font-weight: 600; cursor: pointer; }
.btn.secondary { background: #e2e8f0; color: #0f172a; }
.btn.danger { background: #c62828; }
.btn:disabled { opacity: 0.7; cursor: not-allowed; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 12px; border-bottom: 1px solid #e6eaf2; vertical-align: top; }
thead th { color: #475569; font-size: 13px; }
.error, .success { border-radius: 10px; padding: 8px 10px; }
.error { color: #b42318; background: #feeceb; border: 1px solid #f7cac7; }
.success { color: #166534; background: #edfdf3; border: 1px solid #b7ebc6; }
@media (max-width: 820px) { .fields { grid-template-columns: 1fr; } }
</style>
