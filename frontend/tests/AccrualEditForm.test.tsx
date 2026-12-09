import type { ComponentProps } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, apiRequest } from '../src/api/client'
import type { Accrual } from '../src/api/accruals'
import AccrualEditForm from '../src/pages/AccrualEditForm'

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>()
  return { ...actual, apiRequest: vi.fn() }
})

const request = vi.mocked(apiRequest)
const loadServices = vi.fn<() => Promise<typeof services>>()
const save = vi.fn<() => Promise<Accrual>>()
const services = [
  { code: 'hot_water', name: 'Горячая вода' },
  { code: 'cold_water', name: 'Холодная вода' },
  { code: 'heating', name: 'Отопление' },
]
type Props = ComponentProps<typeof AccrualEditForm>
type User = ReturnType<typeof userEvent.setup>

function accrual(overrides: Partial<Accrual> = {}): Accrual {
  return {
    id: 11, period_start: '2026-10-01', period_end: '2026-10-31', accounting_month: '2026-10-01',
    total_amount: '100.00', unallocated_amount: '50.00', notes: 'Тестовое примечание',
    lines: [
      { id: 101, service_type_code: 'hot_water', description: 'ХВС на ГВС', amount: '20.00' },
      { id: 102, service_type_code: 'hot_water', description: 'ТЭ на ГВС', amount: '30.00' },
    ],
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  loadServices.mockReset().mockResolvedValue(services)
  save.mockReset().mockResolvedValue(accrual())
  request.mockReset().mockImplementation(async (path, options) => {
    if (path === '/service-types' && !options?.method) return loadServices()
    if (path === '/properties/7/accruals/11' && options?.method === 'PUT') return save()
    throw new Error(`Непредусмотренный запрос: ${options?.method ?? 'GET'} ${path}`)
  })
})

function renderForm(overrides: Partial<Props> = {}) {
  const user = userEvent.setup()
  const props: Props = {
    accrual: accrual(), propertyId: 7, onUpdated: vi.fn(), onUnauthorized: vi.fn(), ...overrides,
  }
  return { ...render(<AccrualEditForm {...props} />), user, props }
}

async function openForm(overrides: Partial<Props> = {}) {
  const view = renderForm(overrides)
  await view.user.click(screen.getByRole('button', { name: 'Редактировать' }))
  await screen.findByRole('button', { name: 'Добавить услугу' })
  return view
}

async function replaceAmount(user: User, value: string) {
  await user.clear(screen.getByLabelText('Начислено, ₽'))
  await user.type(screen.getByLabelText('Начислено, ₽'), value)
}

function changedDate(label: string, value: string) {
  // Календарное поле меняется целиком, как при выборе даты в браузере.
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

describe('Открытие редактора и справочник', () => {
  it('до открытия не загружает услуги, а после открытия заполняет исходные поля', async () => {
    const { user } = renderForm()
    expect(request).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Редактировать' }))
    await screen.findByRole('button', { name: 'Добавить услугу' })
    expect(screen.getByLabelText('Начало периода')).toHaveValue('2026-10-01')
    expect(screen.getByLabelText('Конец периода')).toHaveValue('2026-10-31')
    expect(screen.getByLabelText('Месяц учёта')).toHaveValue('2026-10')
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('100.00')
    expect(screen.getAllByLabelText('Сумма, ₽').map((input) => (input as HTMLInputElement).value))
      .toEqual(['20.00', '30.00'])
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/50,00\s*₽/)
  })

  it('ждёт загрузки справочника перед сохранением начисления с услугами', async () => {
    const pending = deferred<typeof services>()
    loadServices.mockReturnValueOnce(pending.promise)
    const { user } = renderForm()
    await user.click(screen.getByRole('button', { name: 'Редактировать' }))
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем виды услуг')
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    await act(async () => { pending.resolve(services) })
    expect(await screen.findByRole('button', { name: 'Сохранить' })).toBeEnabled()
    expect(save).not.toHaveBeenCalled()
  })

  it.each([
    [new ApiError(503, 'Справочник недоступен'), 'Справочник недоступен'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('повторяет загрузку справочника после ошибки, сохраняя введённую сумму', async (error, message) => {
    loadServices.mockRejectedValueOnce(error)
    const { user } = renderForm()
    await user.click(screen.getByRole('button', { name: 'Редактировать' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    await replaceAmount(user, '120')
    await user.click(screen.getByRole('button', { name: 'Повторить загрузку услуг' }))
    await screen.findByRole('button', { name: 'Добавить услугу' })
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('120')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(loadServices).toHaveBeenCalledTimes(2)
  })

  it('передаёт 401 при загрузке услуг обработчику авторизации', async () => {
    loadServices.mockRejectedValueOnce(new ApiError(401, 'Требуется вход'))
    const { user, props } = renderForm()
    await user.click(screen.getByRole('button', { name: 'Редактировать' }))
    await waitFor(() => expect(props.onUnauthorized).toHaveBeenCalledOnce())
    expect(save).not.toHaveBeenCalled()
    expect(props.onUpdated).not.toHaveBeenCalled()
  })

  it('сохраняет начисление без разбивки при пустом справочнике', async () => {
    loadServices.mockResolvedValueOnce([])
    const { user, props } = renderForm({ accrual: accrual({ lines: [], unallocated_amount: '100.00' }) })
    await user.click(screen.getByRole('button', { name: 'Редактировать' }))
    await screen.findByText('Виды услуг не найдены.')
    await replaceAmount(user, '120,50')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(request).toHaveBeenCalledWith('/properties/7/accruals/11', {
      method: 'PUT', json: {
        period_start: '2026-10-01', period_end: '2026-10-31', accounting_month: undefined,
        total_amount: '120.50', notes: 'Тестовое примечание', lines: [],
      },
    })
  })
})

describe('Изменение данных и отмена', () => {
  it('отправляет новые даты, месяц, сумму и разбивку, сохраняя примечание и подходящие описания', async () => {
    const { user, props } = await openForm()
    changedDate('Начало периода', '2026-11-15')
    changedDate('Конец периода', '2026-12-14')
    changedDate('Месяц учёта', '2027-01')
    await replaceAmount(user, '120,50')
    await user.selectOptions(screen.getAllByLabelText('Вид услуги')[0], 'cold_water')
    await user.clear(screen.getAllByLabelText('Сумма, ₽')[0])
    await user.type(screen.getAllByLabelText('Сумма, ₽')[0], '25,50')
    await user.click(screen.getByRole('button', { name: 'Добавить услугу' }))
    await user.selectOptions(screen.getAllByLabelText('Вид услуги')[2], 'heating')
    await user.type(screen.getAllByLabelText('Сумма, ₽')[2], '10')
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/55,00\s*₽/)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(request).toHaveBeenCalledWith('/properties/7/accruals/11', {
      method: 'PUT', json: {
        period_start: '2026-11-15', period_end: '2026-12-14', accounting_month: '2027-01-01',
        total_amount: '120.50', notes: 'Тестовое примечание',
        lines: [
          { service_type_code: 'cold_water', description: null, amount: '25.50' },
          { service_type_code: 'hot_water', description: 'ТЭ на ГВС', amount: '30.00' },
          { service_type_code: 'heating', description: null, amount: '10' },
        ],
      },
    })
    expect(screen.getByRole('button', { name: 'Редактировать' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Начислено, ₽')).not.toBeInTheDocument()
  })

  it('удаляет строки и пересчитывает остаток, позволяя полностью убрать разбивку', async () => {
    const { user, props } = await openForm()
    await user.click(screen.getAllByRole('button', { name: 'Удалить' })[0])
    expect(screen.getByLabelText('Сумма, ₽')).toHaveValue('30.00')
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/70,00\s*₽/)
    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    expect(screen.queryByLabelText('Вид услуги')).not.toBeInTheDocument()
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/100,00\s*₽/)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(request.mock.calls.find(([, options]) => options?.method === 'PUT')?.[1]?.json)
      .toMatchObject({ lines: [] })
  })

  it('автоматический месяц следует за концом периода; ручной выбор можно сбросить', async () => {
    const { user, props } = await openForm()
    changedDate('Конец периода', '2026-11-14')
    expect(screen.getByLabelText('Месяц учёта')).toHaveValue('2026-11')
    changedDate('Месяц учёта', '2026-09')
    changedDate('Конец периода', '2026-12-14')
    expect(screen.getByLabelText('Месяц учёта')).toHaveValue('2026-09')
    await user.click(screen.getByRole('button', { name: 'По месяцу окончания' }))
    expect(screen.getByLabelText('Месяц учёта')).toHaveValue('2026-12')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(request.mock.calls.find(([, options]) => options?.method === 'PUT')?.[1]?.json)
      .toMatchObject({ accounting_month: undefined })
  })

  it.each(['2026-10-01', '2026-09-01'])('отмена восстанавливает все поля и исходный месяц %s', async (month) => {
    const { user, props } = await openForm({ accrual: accrual({ accounting_month: month }) })
    await replaceAmount(user, '1.001')
    changedDate('Начало периода', '2026-09-01')
    changedDate('Конец периода', '2026-12-14')
    changedDate('Месяц учёта', '2027-01')
    await user.selectOptions(screen.getAllByLabelText('Вид услуги')[0], 'cold_water')
    await user.click(screen.getAllByRole('button', { name: 'Удалить' })[1])
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Укажите сумму в рублях')
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    await user.click(screen.getByRole('button', { name: 'Редактировать' }))
    await screen.findByRole('button', { name: 'Добавить услугу' })
    expect(screen.getByLabelText('Начало периода')).toHaveValue('2026-10-01')
    expect(screen.getByLabelText('Конец периода')).toHaveValue('2026-10-31')
    expect(screen.getByLabelText('Месяц учёта')).toHaveValue(month.slice(0, 7))
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('100.00')
    expect(screen.getAllByLabelText('Вид услуги')).toHaveLength(2)
    expect(screen.getAllByLabelText('Вид услуги')[0]).toHaveValue('hot_water')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
    expect(props.onUpdated).not.toHaveBeenCalled()
  })
})

describe('Валидация редактирования', () => {
  it('пустые обязательные поля блокируют отправку', async () => {
    const { user } = await openForm()
    changedDate('Начало периода', '')
    changedDate('Конец периода', '')
    await user.clear(screen.getByLabelText('Начислено, ₽'))
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    for (const label of ['Начало периода', 'Конец периода', 'Месяц учёта', 'Начислено, ₽']) {
      expect(screen.getByLabelText(label)).toBeInvalid()
    }
    expect(save).not.toHaveBeenCalled()
  })

  it('отклоняет обратный период', async () => {
    const { user } = await openForm()
    changedDate('Начало периода', '2026-11-01')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Начало периода не может быть позже окончания')
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['-1', '1.001', '1e3', '1000000000000'])('отклоняет неверную общую сумму %s', async (value) => {
    const { user } = await openForm()
    await replaceAmount(user, value)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Укажите сумму в рублях с точностью до копеек')
    expect(save).not.toHaveBeenCalled()
  })

  it('не отправляет новую строку без выбранной услуги', async () => {
    const { user } = await openForm()
    await user.click(screen.getByRole('button', { name: 'Добавить услугу' }))
    await user.type(screen.getAllByLabelText('Сумма, ₽')[2], '10')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getAllByLabelText('Вид услуги')[2]).toBeInvalid()
    expect(save).not.toHaveBeenCalled()
  })

  it('проверяет точность суммы каждой услуги', async () => {
    const { user } = await openForm()
    await user.clear(screen.getAllByLabelText('Сумма, ₽')[0])
    await user.type(screen.getAllByLabelText('Сумма, ₽')[0], '1.001')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Укажите сумму каждой услуги с точностью до копеек')
    expect(screen.queryByText(/^Без разбивки/)).not.toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
  })

  it('запрещает превышение общей суммы даже на копейку', async () => {
    const { user } = await openForm()
    await replaceAmount(user, '49,99')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Сумма услуг превышает общую сумму начисления')
    expect(save).not.toHaveBeenCalled()
  })

  it('точно складывает копейки при редактировании и нормализует запятые в строках', async () => {
    const { user, props } = await openForm()
    await replaceAmount(user, '0,30')
    for (const [index, amount] of ['0,10', '0,20'].entries()) {
      await user.clear(screen.getAllByLabelText('Сумма, ₽')[index])
      await user.type(screen.getAllByLabelText('Сумма, ₽')[index], amount)
    }
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/0,00\s*₽/)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(request.mock.calls.find(([, options]) => options?.method === 'PUT')?.[1]?.json)
      .toMatchObject({ total_amount: '0.30', lines: [{ amount: '0.10' }, { amount: '0.20' }] })
  })
})

describe('Ошибки и ожидание сохранения', () => {
  it('блокирует повторное сохранение, добавление, удаление строк и отмену до ответа', async () => {
    const pending = deferred<Accrual>()
    save.mockReturnValueOnce(pending.promise)
    const { user, props } = await openForm()
    await user.dblClick(screen.getByRole('button', { name: 'Сохранить' }))
    expect(save).toHaveBeenCalledOnce()
    expect(props.onUpdated).not.toHaveBeenCalled()
    for (const name of ['Сохраняем…', 'Добавить услугу', 'Отмена']) {
      expect(screen.getByRole('button', { name })).toBeDisabled()
    }
    for (const button of screen.getAllByRole('button', { name: 'Удалить' })) expect(button).toBeDisabled()
    await act(async () => { pending.resolve(accrual()) })
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
  })

  it('передаёт 401 при сохранении обработчику авторизации', async () => {
    save.mockRejectedValueOnce(new ApiError(401, 'Требуется вход'))
    const { user, props } = await openForm()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onUnauthorized).toHaveBeenCalledOnce())
    expect(props.onUpdated).not.toHaveBeenCalled()
  })

  it.each([
    [new ApiError(403, 'Изменение запрещено'), 'Изменение запрещено'],
    [new ApiError(404, 'Начисление не найдено'), 'Начисление не найдено'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('показывает ошибку и повторяет сохранение без потери черновика', async (error, message) => {
    save.mockRejectedValueOnce(error)
    const { user, props } = await openForm()
    await replaceAmount(user, '120')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('120')
    expect(props.onUpdated).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(save).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
