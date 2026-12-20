import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { apiRequest, setAccessToken } from '../src/api/client'
import PropertyStatisticsPage from '../src/pages/PropertyStatisticsPage'

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>()
  return { ...actual, apiRequest: vi.fn() }
})

const request = vi.mocked(apiRequest)
const monthly = '/properties/7/statistics/monthly'

beforeEach(() => {
  setAccessToken('test-token')
  request.mockReset().mockImplementation(async (path) => {
    if (path === '/properties/7') return { id: 7, name: 'Тестовый объект', role: 'owner' }
    if (path.startsWith(monthly)) return []
    if (path === '/service-types') return [{ code: 'heating', name: 'Отопление' }]
    throw new Error(`Непредусмотренный запрос: ${path}`)
  })
})

afterEach(() => {
  setAccessToken(null)
  vi.useRealTimers()
})

function HistoryControls() {
  const navigate = useNavigate()
  return <>
    <p data-testid="statistics-search">{useLocation().search}</p>
    <button type="button" onClick={() => navigate(-1)}>Назад в истории</button>
    <button type="button" onClick={() => navigate(1)}>Вперёд в истории</button>
  </>
}

async function openStatistics(query = '') {
  const user = userEvent.setup()
  render(
    <MemoryRouter initialEntries={[`/properties/7/statistics${query}`]}>
      <Routes>
        <Route path="/properties/:propertyId/statistics" element={<><PropertyStatisticsPage /><HistoryControls /></>} />
      </Routes>
    </MemoryRouter>,
  )
  await screen.findByRole('group', { name: 'Быстрые периоды' })
  return user
}

function searchValue() {
  return screen.getByTestId('statistics-search').textContent
}

it('быстрые периоды учитывают текущий месяц и переход через Новый год', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 1, 15, 12))
  const user = await openStatistics()
  await user.selectOptions(await screen.findByLabelText('Услуга'), 'heating')

  for (const [label, start, end] of [
    ['Последние 3 месяца', '2025-12', '2026-02'],
    ['Последние 6 месяцев', '2025-09', '2026-02'],
    ['Этот год', '2026-01', '2026-12'],
  ]) {
    await user.click(screen.getByRole('button', { name: label }))
    expect(screen.getByLabelText('С')).toHaveValue(start)
    expect(screen.getByLabelText('До')).toHaveValue(end)
    expect(searchValue()).toBe(`?month_start=${start}&month_end=${end}`)
    await waitFor(() => expect(request).toHaveBeenCalledWith(`${monthly}?month_start=${start}-01&month_end=${end}-01`))
    expect(request).toHaveBeenCalledWith(`${monthly}?service_type_code=heating&month_start=${start}-01&month_end=${end}-01`)
  }
})

it('восстанавливает фильтр из адреса, записывает только применённые поля и поддерживает историю', async () => {
  const user = await openStatistics('?month_start=2025-11&view=details')
  expect(screen.getByLabelText('С')).toHaveValue('2025-11')
  expect(screen.getByLabelText('До')).toHaveValue('')
  expect(request).toHaveBeenCalledWith(`${monthly}?month_start=2025-11-01`)
  fireEvent.change(screen.getByLabelText('До'), { target: { value: '2026-01' } })
  expect(searchValue()).toBe('?month_start=2025-11&view=details')
  await user.click(screen.getByRole('button', { name: 'Показать' }))
  expect(searchValue()).toBe('?month_start=2025-11&view=details&month_end=2026-01')
  await user.click(screen.getByRole('button', { name: 'Сбросить' }))
  expect(searchValue()).toBe('?view=details')
  expect(screen.getByLabelText('С')).toHaveValue('')
  await user.click(screen.getByRole('button', { name: 'Назад в истории' }))
  expect(screen.getByLabelText('До')).toHaveValue('2026-01')
  expect(screen.getByLabelText('С')).toHaveValue('2025-11')
  await user.click(screen.getByRole('button', { name: 'Вперёд в истории' }))
  expect(screen.getByLabelText('До')).toHaveValue('')
})

it.each([
  ['?month_start=2026-15', 'Не удалось применить период из ссылки'],
  ['?month_start=2026-02&month_end=2026-01', 'Начало диапазона не может быть позже окончания'],
])('отклоняет неверный период из адреса %s', async (query, error) => {
  const user = await openStatistics(query)
  expect(screen.getByRole('alert')).toHaveTextContent(error)
  expect(request).toHaveBeenCalledWith(monthly)
  expect(request.mock.calls.some(([path]) => path.startsWith(`${monthly}?`))).toBe(false)
  await user.click(screen.getByRole('button', { name: 'Сбросить' }))
  expect(searchValue()).toBe('')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
