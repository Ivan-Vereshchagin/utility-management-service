import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useParams } from 'react-router'

import { ApiError, apiRequest, hasAccessToken, setAccessToken } from '../api/client'
import type { Accrual } from '../api/accruals'
import { roleLabels } from '../api/properties'
import type { PropertySummary } from '../api/properties'
import { formatSum } from '../utils/money'
import AccrualCreateForm from './AccrualCreateForm'
import AccrualDeleteButton from './AccrualDeleteButton'
import AccrualEditForm from './AccrualEditForm'
import './PropertyPage.css'

type ServiceType = { code: string; name: string }

const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' })
const monthFormat = new Intl.DateTimeFormat('ru-RU', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

function formatDate(value: string) {
  const [year, month, day] = value.split('-')
  return `${day}.${month}.${year}`
}

function groupServiceAmounts(lines: Accrual['lines']) {
  const grouped = new Map<string, string[]>()
  for (const line of lines) {
    const amounts = grouped.get(line.service_type_code) ?? []
    amounts.push(line.amount)
    grouped.set(line.service_type_code, amounts)
  }
  return Array.from(grouped, ([code, amounts]) => ({ code, amount: formatSum(amounts) }))
}

function PropertyPage() {
  const { propertyId } = useParams()
  const id = Number(propertyId)
  const validId = Number.isSafeInteger(id) && id > 0
  const authorized = hasAccessToken()
  const [property, setProperty] = useState<PropertySummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expired, setExpired] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [reload, setReload] = useState(0)
  const [editing, setEditing] = useState(false)
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [accruals, setAccruals] = useState<Accrual[] | null>(null)
  const [accrualError, setAccrualError] = useState<string | null>(null)
  const [accrualReload, setAccrualReload] = useState(0)
  const [creatingAccrual, setCreatingAccrual] = useState(false)
  const [serviceNames, setServiceNames] = useState<Record<string, string>>({})
  const [filterStart, setFilterStart] = useState('')
  const [filterEnd, setFilterEnd] = useState('')
  const [filterError, setFilterError] = useState<string | null>(null)
  const [appliedFilter, setAppliedFilter] = useState({ start: '', end: '' })

  const handleUnauthorized = useCallback(() => {
    setAccessToken(null)
    setExpired(true)
  }, [])

  const handleNotFound = useCallback(() => setNotFound(true), [])

  useEffect(() => {
    if (!authorized || !validId) return

    let active = true
    apiRequest<PropertySummary>(`/properties/${id}`)
      .then((result) => {
        if (active) setProperty(result)
      })
      .catch((cause: unknown) => {
        if (!active) return
        if (cause instanceof ApiError && cause.status === 401) {
          setAccessToken(null)
          setExpired(true)
        } else if (cause instanceof ApiError && cause.status === 404) {
          setNotFound(true)
        } else {
          setError(
            cause instanceof ApiError
              ? cause.message
              : 'Не удалось связаться с сервером',
          )
        }
      })

    return () => { active = false }
  }, [authorized, id, validId, reload])

  useEffect(() => {
    if (property?.id !== id || expired || notFound) return

    let active = true
    const params = new URLSearchParams()
    if (appliedFilter.start) params.set('period_start', appliedFilter.start)
    if (appliedFilter.end) params.set('period_end', appliedFilter.end)
    const query = params.toString()
    apiRequest<Accrual[]>(`/properties/${id}/accruals${query ? `?${query}` : ''}`)
      .then((result) => {
        if (active) setAccruals(result)
      })
      .catch((cause: unknown) => {
        if (!active) return
        if (cause instanceof ApiError && cause.status === 401) {
          setAccessToken(null)
          setExpired(true)
        } else if (cause instanceof ApiError && cause.status === 404) {
          setNotFound(true)
        } else {
          setAccrualError(
            cause instanceof ApiError
              ? cause.message
              : 'Не удалось связаться с сервером',
          )
        }
      })

    apiRequest<ServiceType[]>('/service-types')
      .then((result) => {
        if (active) {
          setServiceNames(Object.fromEntries(result.map((item) => [item.code, item.name])))
        }
      })
      .catch(() => {})

    return () => { active = false }
  }, [property?.id, id, expired, notFound, accrualReload, appliedFilter])

  function retry() {
    setError(null)
    setReload((value) => value + 1)
  }

  function retryAccruals() {
    setAccruals(null)
    setAccrualError(null)
    setAccrualReload((value) => value + 1)
  }

  function applyFilter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (filterStart && filterEnd && filterStart > filterEnd) {
      setFilterError('Начало диапазона не может быть позже окончания')
      return
    }
    setFilterError(null)
    setAccruals(null)
    setAccrualError(null)
    setAppliedFilter({ start: filterStart, end: filterEnd })
  }

  function resetFilter() {
    setFilterStart('')
    setFilterEnd('')
    setFilterError(null)
    setAccruals(null)
    setAccrualError(null)
    setAppliedFilter({ start: '', end: '' })
  }

  function startEditing() {
    if (property === null) return
    setAddress(property.address)
    setName(property.name ?? '')
    setSaveError(null)
    setEditing(true)
  }

  function cancelEditing() {
    setEditing(false)
    setSaveError(null)
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || property === null || property.role !== 'owner') return

    const trimmedAddress = address.trim()
    if (!trimmedAddress) {
      setSaveError('Укажите адрес')
      return
    }

    setSaveError(null)
    setSaving(true)
    try {
      const updated = await apiRequest<PropertySummary>(`/properties/${property.id}`, {
        method: 'PATCH',
        json: { address: trimmedAddress, name: name.trim() || null },
      })
      setProperty(updated)
      setEditing(false)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setAccessToken(null)
        setExpired(true)
      } else if (cause instanceof ApiError && cause.status === 404) {
        setNotFound(true)
      } else {
        setSaveError(
          cause instanceof ApiError
            ? cause.message
            : 'Не удалось связаться с сервером',
        )
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="property-page">
      <nav className="property-top-nav" aria-label="Навигация по объекту">
        <Link to="/properties">← Все объекты</Link>
      </nav>
      {!authorized || expired ? (
        <p>Войдите в аккаунт, чтобы увидеть объект. <Link to="/login">Войти</Link></p>
      ) : !validId || notFound ? (
        <p role="alert">Объект не найден.</p>
      ) : error ? (
        <div role="alert">
          <p>{error}</p>
          <button type="button" onClick={retry}>Повторить</button>
        </div>
      ) : property === null ? (
        <p role="status">Загружаем объект…</p>
      ) : (
        <>
          <header className="property-header">
            <div className="property-header-top">
              <div className="property-header-details">
                <h1>{property.name || property.address}</h1>
                {property.name && <p className="property-address">{property.address}</p>}
                <p className="property-header-role">Роль: {roleLabels[property.role]}</p>
              </div>
            </div>
            <nav className="property-sections" aria-label="Разделы объекта">
              <Link to={`/properties/${property.id}/statistics`}>Статистика</Link>
              {property.role !== 'reader' && (
                <Link to={`/properties/${property.id}/receipts`}>Загрузить квитанцию</Link>
              )}
              {property.role === 'owner' && (
                <Link to={`/properties/${property.id}/access`}>Совместный доступ</Link>
              )}
              {property.role === 'owner' && !editing && (
                <button type="button" onClick={startEditing}>Редактировать</button>
              )}
              {property.role !== 'reader' && !creatingAccrual && (
                <button
                  type="button"
                  onClick={() => setCreatingAccrual(true)}
                >
                  Добавить начисление
                </button>
              )}
            </nav>
          </header>
          {property.role === 'owner' && (
            editing ? (
              <form className="property-edit-form" onSubmit={handleSave}>
                <label htmlFor="edit-address">Адрес</label>
                <input
                  id="edit-address"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  maxLength={500}
                  required
                />
                <label htmlFor="edit-name">Название (необязательно)</label>
                <input
                  id="edit-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={120}
                />
                {saveError && <p className="property-error" role="alert">{saveError}</p>}
                <div className="property-edit-actions">
                  <button type="submit" disabled={saving}>
                    {saving ? 'Сохраняем…' : 'Сохранить'}
                  </button>
                  <button type="button" disabled={saving} onClick={cancelEditing}>Отмена</button>
                </div>
              </form>
            ) : null
          )}
          <section className="accrual-history">
            <h2>Начисления</h2>
            {property.role !== 'reader' && creatingAccrual && (
              <AccrualCreateForm
                propertyId={property.id}
                onCreated={() => {
                  setCreatingAccrual(false)
                  retryAccruals()
                }}
                onClose={() => setCreatingAccrual(false)}
                onUnauthorized={handleUnauthorized}
                onNotFound={handleNotFound}
              />
            )}
            <form className="accrual-filter" onSubmit={applyFilter}>
              <div>
                <label htmlFor="filter-period-start">С</label>
                <input
                  id="filter-period-start"
                  type="date"
                  value={filterStart}
                  data-empty={filterStart === ''}
                  onChange={(event) => setFilterStart(event.target.value)}
                />
              </div>
              <div>
                <label htmlFor="filter-period-end">До</label>
                <input
                  id="filter-period-end"
                  type="date"
                  value={filterEnd}
                  data-empty={filterEnd === ''}
                  onChange={(event) => setFilterEnd(event.target.value)}
                />
              </div>
              <div className="accrual-filter-actions">
                <button type="submit">Показать</button>
                <button type="button" onClick={resetFilter}>Сбросить</button>
              </div>
              <p className="accrual-filter-hint">
                Фильтр показывает начисления, весь период которых входит в выбранный диапазон.
              </p>
              {filterError && <p className="property-error" role="alert">{filterError}</p>}
            </form>
            {accrualError ? (
              <div role="alert">
                <p>{accrualError}</p>
                <button type="button" onClick={retryAccruals}>Повторить</button>
              </div>
            ) : accruals === null ? (
              <p role="status">Загружаем начисления…</p>
            ) : accruals.length === 0 ? (
              <p>{appliedFilter.start || appliedFilter.end
                ? 'Начислений за выбранный период нет.'
                : 'Начислений пока нет.'}</p>
            ) : (
              <ul className="accrual-list">
                {accruals.map((accrual) => (
                  <li key={accrual.id} className="accrual-card">
                    <div className="accrual-heading">
                      <h3>
                        {formatDate(accrual.period_start)} — {formatDate(accrual.period_end)}
                      </h3>
                      <strong>{rubles.format(Number(accrual.total_amount))}</strong>
                    </div>
                    <p className="accrual-accounting-month-label">Месяц учёта: {monthFormat.format(
                      new Date(`${accrual.accounting_month}T00:00:00Z`),
                    )}</p>
                    {accrual.lines.length > 0 && (
                      <ul className="accrual-lines">
                        {groupServiceAmounts(accrual.lines).map((service) => (
                          <li key={service.code}>
                            <span>
                              {serviceNames[service.code] ?? service.code}
                            </span>
                            <span>{service.amount}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {Number(accrual.unallocated_amount) > 0 && (
                      <p className="accrual-unallocated">Без разбивки по услугам: {rubles.format(Number(accrual.unallocated_amount))}</p>
                    )}
                    {property.role !== 'reader' && (
                      <div className="accrual-card-actions">
                        <AccrualEditForm
                          accrual={accrual}
                          propertyId={property.id}
                          onUpdated={retryAccruals}
                          onUnauthorized={handleUnauthorized}
                          deleteAction={(
                            <AccrualDeleteButton
                              accrualId={accrual.id}
                              propertyId={property.id}
                              onDeleted={retryAccruals}
                              onUnauthorized={handleUnauthorized}
                            />
                          )}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  )
}

export default PropertyPage
