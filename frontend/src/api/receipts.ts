export type ParsedReceipt = {
  address: string | null
  period_start: string | null
  period_end: string | null
  total_amount: string | null
  lines: {
    service_type_code: string
    description: string
    amount: string
  }[]
  category_totals: Record<string, string>
  unallocated_amount: string | null
}

export type PdfInspection = {
  filename: string | null
  page_count: number
  pages: { number: number; text: string; source: 'embedded' | 'ocr'; rotation: number }[]
  status: 'text_found' | 'ocr_used' | 'needs_ocr'
  truncated: boolean
  timings_ms: Record<string, number>
  parsed: ParsedReceipt
}
