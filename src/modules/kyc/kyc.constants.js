export const EDITABLE_KYC_STATES = new Set(['draft', 'needs_info', 'rejected'])
export const REVIEWABLE_KYC_STATES = new Set(['submitted', 'under_review'])

export const REQUIRED_KYC_DOCUMENTS = [
  { docType: 'gst_certificate', label: 'GST Registration Certificate (sample)' },
  { docType: 'pan_card', label: 'Business / Proprietor PAN Card (sample)' },
  { docType: 'cancelled_cheque', label: 'Cancelled Cheque / Bank Proof (sample)' },
  { docType: 'address_proof', label: 'Registered Business Address Proof (sample)' },
]

export const REQUIRED_KYC_DOC_TYPES = REQUIRED_KYC_DOCUMENTS.map((d) => d.docType)
export const MAX_SELLER_DOCUMENTS = 8

export function evaluateSellerCompleteness(profile, documents = []) {
  const missingFields = []
  if (!profile?.storeName?.trim()) missingFields.push('storeName')
  if (!profile?.businessName?.trim()) missingFields.push('businessName')
  if (!profile?.businessType?.trim()) missingFields.push('businessType')
  if (!profile?.stateCode?.trim()) missingFields.push('stateCode')
  if (!profile?.serviceRegion?.trim()) missingFields.push('serviceRegion')
  if (!profile?.supportEmail?.trim()) missingFields.push('supportEmail')
  if (!profile?.supportPhone?.trim()) missingFields.push('supportPhone')

  const presentTypes = new Set(documents.map((d) => d.docType))
  const missingDocTypes = REQUIRED_KYC_DOC_TYPES.filter((t) => !presentTypes.has(t))

  return {
    missingFields,
    missingDocTypes,
    businessComplete: missingFields.length === 0,
    documentsComplete: missingDocTypes.length === 0,
    readyToSubmit: missingFields.length === 0 && missingDocTypes.length === 0,
    completedFieldsCount: 7 - missingFields.length,
    totalFieldsCount: 7,
    completedDocsCount: REQUIRED_KYC_DOC_TYPES.length - missingDocTypes.length,
    totalDocsCount: REQUIRED_KYC_DOC_TYPES.length,
  }
}
