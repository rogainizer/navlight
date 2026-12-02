export const insuranceOptions = [
  { value: 'none', label: 'No insurance' },
  { value: 'series', label: 'Series event up to 3 hours: $2 per adult, capped at $250' },
  { value: 'long', label: 'Longer or one-off event: $2 per adult, capped at $500' },
]

export function insuranceLabel(value) {
  return insuranceOptions.find((option) => option.value === (value || 'none'))?.label || value
}
