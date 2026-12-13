import { useState } from 'react'
import type { FormEvent } from 'react'
import { useSearchParams } from 'react-router'

import MonthlyStatistics from './MonthlyStatistics'
import PropertySectionShell from './PropertySectionShell'
import ServiceComparison from './ServiceComparison'
import ServiceStatistics from './ServiceStatistics'

type MonthRange = { start: string; end: string }

const monthPattern = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/
const invalidOrderMessage = 'Начало диапазона не может быть позже окончания'

function monthValue(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function StatisticsFilter({ source, initialRange, urlError, onApply }: {
  source: string
  initialRange: MonthRange
  urlError: string | null
  onApply: (range: MonthRange) => void
}) {
  const [previousSource, setPreviousSource] = useState(source)
  const [draft, setDraft] = useState(initialRange)
  const [filterError, setFilterError] = useState<string | null>(null)
  if (source !== previousSource) {
    setPreviousSource(source)
    setDraft(initialRange)
    setFilterError(null)
  }

  function applyRange(range: MonthRange) {
    setDraft(range)
    setFilterError(null)
    onApply(range)
  }

  function applyFilter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if ([draft.start, draft.end].some((month) => month && !monthPattern.test(month))) {
      setFilterError('Укажите месяц и год от 0001 до 9999')
      return
    }
    if (draft.start && draft.end && draft.start > draft.end) {
      setFilterError(invalidOrderMessage)
      return
    }
    applyRange(draft)
  }

  function applyRecentMonths(count: number) {
    const now = new Date()
    const first = new Date(now.getFullYear(), now.getMonth() - count + 1, 1)
    applyRange({ start: monthValue(first), end: monthValue(now) })
  }

  function applyCurrentYear() {
    const year = new Date().getFullYear()
    applyRange({ start: `${year}-01`, end: `${year}-12` })
  }

  return (
    <>
      <div className="statistics-presets" role="group" aria-label="Быстрые периоды">
        <button type="button" onClick={() => applyRecentMonths(3)}>Последние 3 месяца</button>
        <button type="button" onClick={() => applyRecentMonths(6)}>Последние 6 месяцев</button>
        <button type="button" onClick={applyCurrentYear}>Этот год</button>
      </div>
      <form className="statistics-filter" onSubmit={applyFilter}>
        <div>
          <label htmlFor="statistics-month-start">С</label>
          <input
            id="statistics-month-start"
            type="month"
            value={draft.start}
            onChange={(event) => setDraft({ ...draft, start: event.target.value })}
          />
        </div>
        <div>
          <label htmlFor="statistics-month-end">До</label>
          <input
            id="statistics-month-end"
            type="month"
            value={draft.end}
            onChange={(event) => setDraft({ ...draft, end: event.target.value })}
          />
        </div>
        <div className="statistics-filter-actions">
          <button type="submit">Показать</button>
          <button type="button" onClick={() => applyRange({ start: '', end: '' })}>Сбросить</button>
        </div>
        <p className="statistics-filter-hint">
          Показаны месяцы, в которых есть начисления по объекту.
        </p>
        {(filterError || urlError) && <p className="property-error" role="alert">{filterError || urlError}</p>}
      </form>
    </>
  )
}

function PropertyStatisticsContent({
  propertyId, onUnauthorized, onNotFound,
}: {
  propertyId: number
  onUnauthorized: () => void
  onNotFound: () => void
}) {
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const rawStart = searchParams.get('month_start') ?? ''
  const rawEnd = searchParams.get('month_end') ?? ''
  const start = monthPattern.test(rawStart) ? rawStart : ''
  const end = monthPattern.test(rawEnd) ? rawEnd : ''
  let urlError = null
  if (start !== rawStart || end !== rawEnd) {
    urlError = 'Не удалось применить период из ссылки. Выберите месяцы вручную.'
  } else if (start && end && start > end) {
    urlError = invalidOrderMessage
  }
  const appliedFilter = urlError ? { start: '', end: '' } : { start, end }
  const month = selectedMonth?.slice(0, 7) ?? ''
  const visibleMonth = (!appliedFilter.start || month >= appliedFilter.start)
    && (!appliedFilter.end || month <= appliedFilter.end) ? selectedMonth : null

  function updateFilter(range: MonthRange) {
    const next = new URLSearchParams(searchParams)
    if (range.start) next.set('month_start', range.start)
    else next.delete('month_start')
    if (range.end) next.set('month_end', range.end)
    else next.delete('month_end')
    if (next.toString() === searchParams.toString()) return
    setSelectedMonth(null)
    setSearchParams(next)
  }

  return (
    <section className="property-statistics">
      <h2>Начисления по месяцам</h2>
      <p>Месяцы определяются по месяцу учёта начислений.</p>
      <StatisticsFilter
        source={JSON.stringify([rawStart, rawEnd])}
        initialRange={{ start, end }}
        urlError={urlError}
        onApply={updateFilter}
      />
      <MonthlyStatistics
        propertyId={propertyId}
        reload={0}
        monthStart={appliedFilter.start}
        monthEnd={appliedFilter.end}
        selectedMonth={visibleMonth}
        setSelectedMonth={setSelectedMonth}
        onUnauthorized={onUnauthorized}
        onNotFound={onNotFound}
      />
      <h2>Распределение по услугам</h2>
      <ServiceStatistics
        propertyId={propertyId}
        reload={0}
        month={visibleMonth}
        onUnauthorized={onUnauthorized}
        onNotFound={onNotFound}
      />
      <h2>Сравнение услуги по месяцам</h2>
      <ServiceComparison
        propertyId={propertyId}
        reload={0}
        monthStart={appliedFilter.start}
        monthEnd={appliedFilter.end}
        onUnauthorized={onUnauthorized}
        onNotFound={onNotFound}
      />
    </section>
  )
}

function PropertyStatisticsPage() {
  return (
    <PropertySectionShell title="Статистика">
      {(property, onUnauthorized, onNotFound) => (
        <PropertyStatisticsContent
          key={property.id}
          propertyId={property.id}
          onUnauthorized={onUnauthorized}
          onNotFound={onNotFound}
        />
      )}
    </PropertySectionShell>
  )
}

export default PropertyStatisticsPage
