import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

import { ApiError, apiRequest } from '../api/client'

type InitialValues = {
  period_start: string | null
  period_end: string | null
  total_amount: string | null
  lines: { service_type_code: string; amount: string; description: string }[]
}

type Props = {
  propertyId: number
  onCreated: () => void
  onClose: () => void
  onUnauthorized: () => void
  onNotFound: () => void
  initialValues?: InitialValues
  submitLabel?: string
  canSubmit?: boolean
}

type ServiceType = { code: string; name: string }
type LineDraft = { id: number; serviceTypeCode: string; amount: string; description: string }

const moneyPattern = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' })

function toKopeks(value: string): number | null {
  const normalized = value.trim().replace(',', '.')
  if (!moneyPattern.test(normalized)) return null
  const [whole, fraction = ''] = normalized.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

function AccrualCreateForm({
  propertyId, onCreated, onClose, onUnauthorized, onNotFound,
  initialValues, submitLabel = 'Сохранить', canSubmit = true,
}: Props) {
  const nextLineId = useRef(initialValues?.lines.length ?? 0)
  const [periodStart, setPeriodStart] = useState(initialValues?.period_start ?? '')
  const [periodEnd, setPeriodEnd] = useState(initialValues?.period_end ?? '')
  const [accountingMonth, setAccountingMonth] = useState<string | null>(null)
  const [totalAmount, setTotalAmount] = useState(initialValues?.total_amount ?? '')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lines, setLines] = useState<LineDraft[]>(() => initialValues?.lines.map((line, index) => ({
    id: index + 1,
    serviceTypeCode: line.service_type_code,
    amount: line.amount,
    description: line.description,
  })) ?? [])
  const [serviceTypes, setServiceTypes] = useState<ServiceType[] | null>(null)
  const [serviceError, setServiceError] = useState<string | null>(null)
  const [serviceReload, setServiceReload] = useState(0)

  useEffect(() => {
    let active = true
    apiRequest<ServiceType[]>('/service-types')
      .then((result) => {
        if (active) setServiceTypes(result)
      })
      .catch((cause: unknown) => {
        if (!active) return
        if (cause instanceof ApiError && cause.status === 401) {
          onUnauthorized()
        } else {
          setServiceError(
            cause instanceof ApiError
              ? cause.message
              : 'Не удалось связаться с сервером',
          )
        }
      })

    return () => { active = false }
  }, [serviceReload, onUnauthorized])

  function addLine() {
    nextLineId.current += 1
    setLines((current) => [
      ...current,
      { id: nextLineId.current, serviceTypeCode: '', amount: '', description: '' },
    ])
  }

  function updateLine(id: number, changes: Partial<LineDraft>) {
    setLines((current) => current.map((line) =>
      line.id === id ? { ...line, ...changes } : line,
    ))
  }

  function retryServiceTypes() {
    setServiceTypes(null)
    setServiceError(null)
    setServiceReload((value) => value + 1)
  }

  const totalKopeks = toKopeks(totalAmount)
  const lineAmounts = lines.map((line) => toKopeks(line.amount))
  const allocatedKopeks = lineAmounts.reduce<number>(
    (sum, amount) => sum + (amount ?? 0), 0,
  )
  const remainingKopeks = totalKopeks !== null && lineAmounts.every((amount) => amount !== null)
    ? totalKopeks - allocatedKopeks
    : null

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !canSubmit) return

    if (periodStart > periodEnd) {
      setError('Начало периода не может быть позже окончания')
      return
    }

    const amount = totalAmount.trim().replace(',', '.')
    if (totalKopeks === null) {
      setError('Укажите сумму в рублях с точностью до копеек')
      return
    }

    if (lines.some((line) => !serviceTypes?.some((item) => item.code === line.serviceTypeCode))) {
      setError('Выберите вид услуги для каждой строки')
      return
    }
    if (lineAmounts.some((lineAmount) => lineAmount === null)) {
      setError('Укажите сумму каждой услуги с точностью до копеек')
      return
    }
    if (allocatedKopeks > totalKopeks) {
      setError('Сумма услуг превышает общую сумму начисления')
      return
    }
    if (lines.some((line) => line.description.length > 255)) {
      setError('Сократите название строки из квитанции до 255 символов')
      return
    }

    setError(null)
    setPending(true)
    try {
      await apiRequest<unknown>(`/properties/${propertyId}/accruals`, {
        method: 'POST',
        json: {
          period_start: periodStart,
          period_end: periodEnd,
          accounting_month: accountingMonth === null ? undefined : `${accountingMonth}-01`,
          total_amount: amount,
          lines: lines.map((line) => ({
            service_type_code: line.serviceTypeCode,
            amount: line.amount.trim().replace(',', '.'),
            description: line.description.trim() || undefined,
          })),
        },
      })
      onCreated()
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        onUnauthorized()
      } else if (cause instanceof ApiError && cause.status === 404) {
        onNotFound()
      } else {
        setError(
          cause instanceof ApiError
            ? cause.message
            : 'Не удалось связаться с сервером',
        )
      }
    } finally {
      setPending(false)
    }
  }

  const monthValue = accountingMonth ?? periodEnd.slice(0, 7)

  return (
    <form id="accrual-create-form" className="accrual-create-form" onSubmit={handleSubmit}>
      <fieldset className="accrual-create-fields" disabled={pending}>
        <label htmlFor="accrual-period-start">Начало периода</label>
        <input
          id="accrual-period-start"
          type="date"
          value={periodStart}
          data-empty={periodStart === ''}
          onChange={(event) => setPeriodStart(event.target.value)}
          required
        />
        <label htmlFor="accrual-period-end">Конец периода</label>
        <input
          id="accrual-period-end"
          type="date"
          value={periodEnd}
          data-empty={periodEnd === ''}
          onChange={(event) => setPeriodEnd(event.target.value)}
          required
        />
        <label htmlFor="accrual-accounting-month">Месяц учёта</label>
        <div className="accrual-accounting-month">
          <input
            id="accrual-accounting-month"
            type="month"
            value={monthValue}
            data-empty={monthValue === ''}
            onChange={(event) => setAccountingMonth(event.target.value)}
            required
          />
          {accountingMonth !== null && (
            <button type="button" onClick={() => setAccountingMonth(null)}>
              По месяцу окончания
            </button>
          )}
        </div>
        <label htmlFor="accrual-total-amount">Начислено, ₽</label>
        <input
          id="accrual-total-amount"
          type="text"
          inputMode="decimal"
          maxLength={15}
          value={totalAmount}
          onChange={(event) => setTotalAmount(event.target.value)}
          required
        />
        <h3>Услуги</h3>
        {serviceError ? (
          <div role="alert">
            <p>{serviceError}</p>
            <button type="button" onClick={retryServiceTypes}>Повторить загрузку услуг</button>
          </div>
        ) : serviceTypes === null ? (
          <p role="status">Загружаем виды услуг…</p>
        ) : serviceTypes.length === 0 ? (
          <p>Виды услуг не найдены.</p>
        ) : (
          <>
            {lines.map((line) => (
              <div className="accrual-line-row" key={line.id}>
                <div>
                  <label htmlFor={`accrual-service-${line.id}`}>Вид услуги</label>
                  <select
                    id={`accrual-service-${line.id}`}
                    value={line.serviceTypeCode}
                    onChange={(event) => updateLine(line.id, { serviceTypeCode: event.target.value })}
                    required
                  >
                    <option value="">Выберите услугу</option>
                    {serviceTypes.map((service) => (
                      <option key={service.code} value={service.code}>{service.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`accrual-line-amount-${line.id}`}>Сумма, ₽</label>
                  <input
                    id={`accrual-line-amount-${line.id}`}
                    type="text"
                    inputMode="decimal"
                    maxLength={15}
                    value={line.amount}
                    onChange={(event) => updateLine(line.id, { amount: event.target.value })}
                    required
                  />
                </div>
                <button type="button" disabled={pending} onClick={() =>
                  setLines((current) => current.filter((item) => item.id !== line.id))
                }>
                  Удалить
                </button>
                {initialValues && (
                  <div className="receipt-line-description">
                    <label htmlFor={`accrual-line-description-${line.id}`}>Название строки в квитанции</label>
                    <input
                      id={`accrual-line-description-${line.id}`}
                      value={line.description}
                      maxLength={255}
                      onChange={(event) => updateLine(line.id, { description: event.target.value })}
                    />
                  </div>
                )}
              </div>
            ))}
            <button type="button" disabled={pending} onClick={addLine}>Добавить услугу</button>
          </>
        )}
        {remainingKopeks !== null && remainingKopeks >= 0 && (
          <p>Без разбивки по услугам: {rubles.format(remainingKopeks / 100)}</p>
        )}
        {remainingKopeks !== null && remainingKopeks < 0 && (
          <p className="property-error" role="alert">Сумма услуг превышает начисление на {rubles.format(-remainingKopeks / 100)}</p>
        )}
        {initialValues && serviceTypes && (
          <details className="receipt-category-totals" open>
            <summary>Суммы по категориям</summary>
            <p>Суммы распределённых строк. Нераспределённый остаток показан отдельно.</p>
            <dl>
              {serviceTypes.map((service) => {
                const amounts = lines.filter((line) => line.serviceTypeCode === service.code)
                  .map((line) => toKopeks(line.amount))
                const sum = amounts.some((amount) => amount === null)
                  ? null : amounts.reduce<number>((total, amount) => total + (amount ?? 0), 0)
                return (
                  <div key={service.code}>
                    <dt>{service.name}</dt>
                    <dd>{sum === null ? 'Проверьте суммы' : rubles.format(sum / 100)}</dd>
                  </div>
                )
              })}
            </dl>
          </details>
        )}
      </fieldset>
      {error && <p className="property-error" role="alert">{error}</p>}
      <div className="accrual-create-actions">
        <button type="submit" disabled={pending || !canSubmit}>
          {pending ? 'Сохраняем…' : submitLabel}
        </button>
        <button type="button" disabled={pending} onClick={onClose}>Отмена</button>
      </div>
    </form>
  )
}

export default AccrualCreateForm
