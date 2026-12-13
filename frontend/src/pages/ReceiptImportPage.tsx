import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useNavigate } from 'react-router'

import { ApiError, apiRequest } from '../api/client'
import type { PropertySummary } from '../api/properties'
import type { PdfInspection } from '../api/receipts'
import AccrualCreateForm from './AccrualCreateForm'
import PropertySectionShell from './PropertySectionShell'
import './ReceiptImportPage.css'

type Props = {
  property: PropertySummary
  onUnauthorized: () => void
  onNotFound: () => void
}

function ReceiptImport({ property, onUnauthorized, onNotFound }: Props) {
  const navigate = useNavigate()
  const [file, setFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [inspection, setInspection] = useState<PdfInspection | null>(null)
  const [pending, setPending] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [addressConfirmed, setAddressConfirmed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const fileInput = useRef<HTMLInputElement | null>(null)

  useEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [])

  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(new Blob([file], { type: 'application/pdf' }))
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  useEffect(() => {
    if (!pending) return
    const start = Date.now()
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [pending])

  async function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !file) return
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setError('Выберите PDF-файл')
      return
    }
    if (file.size === 0 || file.size > 10 * 1024 * 1024) {
      setError('Выберите непустой PDF размером до 10 МБ')
      return
    }

    const controller = new AbortController()
    request.current = controller
    setError(null)
    setElapsed(0)
    setPending(true)
    const formData = new FormData()
    formData.append('file', file)
    try {
      const result = await apiRequest<PdfInspection>('/receipts/inspect-pdf', {
        method: 'POST', formData, signal: controller.signal,
      })
      if (controller.signal.aborted) return
      setInspection(result)
      setAddressConfirmed(false)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof ApiError && cause.status === 401) {
        onUnauthorized()
      } else {
        setError(cause instanceof ApiError ? cause.message : 'Не удалось связаться с сервером. Повторите распознавание.')
      }
    } finally {
      if (request.current === controller) {
        setPending(false)
        request.current = null
      }
    }
  }

  function discard() {
    request.current?.abort()
    request.current = null
    setPending(false)
    setInspection(null)
    setFile(null)
    if (fileInput.current) fileInput.current.value = ''
    setPreviewUrl(null)
    setAddressConfirmed(false)
    setError(null)
  }

  if (property.role === 'reader') {
    return <p className="receipt-reader-notice" role="alert">Загрузка квитанций доступна владельцу и редактору объекта.</p>
  }

  return (
    <div className="receipt-import">
      {!inspection ? (
        <form className="receipt-upload" onSubmit={inspect} aria-busy={pending}>
          <h2>Выберите квитанцию</h2>
          <div className="receipt-file-picker">
            <input
              id="receipt-file"
              ref={fileInput}
              type="file"
              accept="application/pdf,.pdf"
              required
              disabled={pending}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null)
                setError(null)
              }}
            />
            <label htmlFor="receipt-file">Выберите файл</label>
          </div>
          {file && <p className="receipt-file-name">{file.name}</p>}
          {error && <p className="property-error" role="alert">{error}</p>}
          {pending && (
            <div className="receipt-processing" role="status">
              <span className="receipt-spinner" aria-hidden="true" />
              <p>Распознаём квитанцию… Прошло {elapsed} с.</p>
            </div>
          )}
          <div className="receipt-actions">
            <button type="submit" disabled={pending || !file}>
              {pending ? 'Распознаём…' : 'Распознать квитанцию'}
            </button>
            {pending && <button className="receipt-secondary" type="button" onClick={discard}>Отмена</button>}
          </div>
        </form>
      ) : (
        <>
          <section className="receipt-review" aria-labelledby="receipt-review-title">
            <h2 id="receipt-review-title">Проверьте результат</h2>
            <p>{inspection.filename ?? file?.name} · Страниц: {inspection.page_count}</p>
            <p>Исправьте ошибки распознавания. Начисление создастся после вашего подтверждения.</p>
            {inspection.status === 'needs_ocr' && (
              <p className="receipt-warning" role="status">Текст не удалось распознать. Заполните начисление вручную по документу.</p>
            )}
            {inspection.truncated && (
              <p className="receipt-warning" role="status">Обработана только часть текста. Проверьте период, общую сумму и все услуги по документу.</p>
            )}
            <dl className="receipt-addresses">
              <div><dt>Адрес выбранного объекта</dt><dd>{property.address}</dd></div>
              <div><dt>Адрес из квитанции</dt><dd>{inspection.parsed.address ?? 'Не удалось определить'}</dd></div>
            </dl>
            <label className="receipt-confirm-address">
              <input
                type="checkbox"
                checked={addressConfirmed}
                onChange={(event) => setAddressConfirmed(event.target.checked)}
              />
              <span>Подтверждаю, что квитанция относится к этому объекту</span>
            </label>
            {previewUrl && (
              <details className="receipt-document">
                <summary>Посмотреть PDF</summary>
                <a href={previewUrl} target="_blank" rel="noreferrer">Открыть в отдельной вкладке</a>
                <iframe src={previewUrl} title="Загруженная квитанция" />
              </details>
            )}
          </section>
          <section className="receipt-draft" aria-labelledby="receipt-draft-title">
            <h2 id="receipt-draft-title">Начисление</h2>
            <p>Разбивка может быть неполной. Распределите остаток вручную или сохраните его без категории.</p>
            <AccrualCreateForm
              propertyId={property.id}
              initialValues={inspection.parsed}
              submitLabel="Подтвердить и создать начисление"
              canSubmit={addressConfirmed}
              onCreated={() => navigate(`/properties/${property.id}`, { replace: true })}
              onClose={discard}
              onUnauthorized={onUnauthorized}
              onNotFound={onNotFound}
            />
          </section>
        </>
      )}
    </div>
  )
}

function ReceiptImportPage() {
  return (
    <PropertySectionShell title="Загрузка квитанции" showPropertySubtitle={false}>
      {(property, onUnauthorized, onNotFound) => (
        <ReceiptImport key={property.id} property={property} onUnauthorized={onUnauthorized} onNotFound={onNotFound} />
      )}
    </PropertySectionShell>
  )
}

export default ReceiptImportPage
