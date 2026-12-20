import type { ComponentProps } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, apiRequest } from '../src/api/client'
import AccrualCreateForm from '../src/pages/AccrualCreateForm'

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>()
  return { ...actual, apiRequest: vi.fn() }
})

const request = vi.mocked(apiRequest)
const services = [
  { code: 'cold_water', name: 'Холодная вода' },
  { code: 'hot_water', name: 'Горячая вода' },
  { code: 'heating', name: 'Отопление' },
  { code: 'other', name: 'Прочие услуги' },
]
type Props = ComponentProps<typeof AccrualCreateForm>
type User = ReturnType<typeof userEvent.setup>

beforeEach(() => {
  request.mockReset()
  request.mockResolvedValue(services)
})

function renderForm(overrides: Partial<Props> = {}) {
  const user = userEvent.setup()
  const props: Props = {
    propertyId: 7,
    onCreated: vi.fn(), onClose: vi.fn(), onUnauthorized: vi.fn(), onNotFound: vi.fn(),
    ...overrides,
  }
  const view = render(<AccrualCreateForm {...props} />)
  return { ...view, user, props }
}

async function readyForm(overrides: Partial<Props> = {}) {
  const view = renderForm(overrides)
  await screen.findByRole('button', { name: 'Добавить услугу' })
  return view
}

async function fillRequired(user: User, amount = '100') {
  // Значение календаря меняется целиком, как при выборе даты в браузере.
  fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '2026-10-01' } })
  fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-10-31' } })
  await user.clear(screen.getByLabelText('Начислено, ₽'))
  await user.type(screen.getByLabelText('Начислено, ₽'), amount)
}

async function addService(user: User, code: string, amount: string) {
  await user.click(screen.getByRole('button', { name: 'Добавить услугу' }))
  const selects = screen.getAllByLabelText('Вид услуги')
  await user.selectOptions(selects.at(-1)!, code)
  await user.type(screen.getAllByLabelText('Сумма, ₽').at(-1)!, amount)
}

function postCalls() {
  return request.mock.calls.filter(([, options]) => options?.method === 'POST')
}

describe('Загрузка справочника', () => {
  it('показывает ожидание до загрузки услуг', async () => {
    let resolve!: (value: typeof services) => void
    request.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    renderForm()
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем виды услуг')
    expect(screen.queryByRole('button', { name: 'Добавить услугу' })).not.toBeInTheDocument()
    await act(async () => { resolve(services) })
    expect(await screen.findByRole('button', { name: 'Добавить услугу' })).toBeEnabled()
  })

  it('позволяет повторить загрузку после ошибки и сохраняет введённые данные', async () => {
    request.mockRejectedValueOnce(new ApiError(503, 'Справочник недоступен'))
    const { user } = renderForm()
    expect(await screen.findByRole('alert')).toHaveTextContent('Справочник недоступен')
    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Повторить загрузку услуг' }))
    await screen.findByRole('button', { name: 'Добавить услугу' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('100')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('сообщает об истёкшей авторизации при загрузке услуг', async () => {
    request.mockRejectedValueOnce(new ApiError(401, 'Требуется вход'))
    const { props } = renderForm()
    await waitFor(() => expect(props.onUnauthorized).toHaveBeenCalledOnce())
    expect(postCalls()).toHaveLength(0)
  })

  it('отображает пустой справочник', async () => {
    request.mockResolvedValueOnce([])
    renderForm()
    expect(await screen.findByText('Виды услуг не найдены.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Добавить услугу' })).not.toBeInTheDocument()
  })
})

describe('Создание и валидация', () => {
  it('отправляет начисление без услуг и уведомляет об успешном создании', async () => {
    const { user, props } = await readyForm()
    await fillRequired(user, '100,25')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(postCalls()).toEqual([['/properties/7/accruals', {
      method: 'POST', json: {
        period_start: '2026-10-01', period_end: '2026-10-31',
        accounting_month: undefined, total_amount: '100.25', lines: [],
      },
    }]])
  })

  it('обязательные пустые поля блокируют отправку', async () => {
    const { user } = await readyForm()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByLabelText('Начало периода')).toBeInvalid()
    expect(screen.getByLabelText('Конец периода')).toBeInvalid()
    expect(screen.getByLabelText('Начислено, ₽')).toBeInvalid()
    expect(postCalls()).toHaveLength(0)
  })

  it('отклоняет обратный диапазон дат', async () => {
    const { user } = await readyForm()
    await fillRequired(user)
    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '2026-11-01' } })
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Начало периода не может быть позже окончания')
    expect(postCalls()).toHaveLength(0)
  })

  it.each(['-1', '1.001', '1e3', '1000000000000'])('отклоняет неверную общую сумму %s', async (amount) => {
    const { user } = await readyForm()
    await fillRequired(user, amount)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Укажите сумму в рублях с точностью до копеек')
    expect(postCalls()).toHaveLength(0)
  })

  it('проверяет сумму каждой строки услуги', async () => {
    const { user } = await readyForm()
    await fillRequired(user)
    await addService(user, 'cold_water', '1.001')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Укажите сумму каждой услуги с точностью до копеек')
    expect(postCalls()).toHaveLength(0)
  })

  it('не отправляет строку без выбранной услуги', async () => {
    const { user } = await readyForm()
    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Добавить услугу' }))
    await user.type(screen.getByLabelText('Сумма, ₽'), '25')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByLabelText('Вид услуги')).toBeInvalid()
    expect(postCalls()).toHaveLength(0)
  })

  it('запрещает превышение общей суммы даже на одну копейку', async () => {
    const { user } = await readyForm()
    await fillRequired(user, '0.30')
    await addService(user, 'hot_water', '0.10')
    await addService(user, 'cold_water', '0.21')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getAllByRole('alert').some((item) => item.textContent?.includes('Сумма услуг превышает'))).toBe(true)
    expect(postCalls()).toHaveLength(0)
  })

  it('точно складывает копейки и нормализует запятую в строках', async () => {
    const { user, props } = await readyForm()
    await fillRequired(user, '0,30')
    await addService(user, 'hot_water', '0,10')
    await addService(user, 'cold_water', '0,20')
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/0,00\s*₽/)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(postCalls()[0][1]?.json).toMatchObject({
      total_amount: '0.30',
      lines: [
        { service_type_code: 'hot_water', amount: '0.10' },
        { service_type_code: 'cold_water', amount: '0.20' },
      ],
    })
  })
})

describe('Редактирование разбивки и месяца учёта', () => {
  it('пересчитывает остаток после изменения суммы и удаления строки', async () => {
    const { user } = await readyForm()
    await fillRequired(user)
    await addService(user, 'cold_water', '25')
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/75,00\s*₽/)
    await user.clear(screen.getByLabelText('Сумма, ₽'))
    await user.type(screen.getByLabelText('Сумма, ₽'), '40')
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/60,00\s*₽/)
    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    expect(screen.queryByLabelText('Вид услуги')).not.toBeInTheDocument()
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/100,00\s*₽/)
  })

  it('группирует компоненты одной категории и пересчитывает сводку при смене услуги', async () => {
    const { user } = await readyForm({ initialValues: {
      period_start: '2026-10-01', period_end: '2026-10-31', total_amount: '100.00',
      lines: [
        { service_type_code: 'hot_water', description: 'Вода', amount: '30.00' },
        { service_type_code: 'hot_water', description: 'Подогрев', amount: '20.00' },
      ],
    } })
    const hotTotal = () => screen.getByText('Горячая вода', { selector: 'dt' }).nextElementSibling
    const heatingTotal = () => screen.getByText('Отопление', { selector: 'dt' }).nextElementSibling
    expect(hotTotal()).toHaveTextContent(/50,00\s*₽/)
    expect(heatingTotal()).toHaveTextContent(/0,00\s*₽/)
    await user.selectOptions(screen.getAllByLabelText('Вид услуги')[0], 'heating')
    expect(hotTotal()).toHaveTextContent(/20,00\s*₽/)
    expect(heatingTotal()).toHaveTextContent(/30,00\s*₽/)
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/50,00\s*₽/)
  })

  it('редактирует распознанное название и сохраняет его без пробелов по краям', async () => {
    const { user, props } = await readyForm({ initialValues: {
      period_start: '2026-10-01', period_end: '2026-10-31', total_amount: '100.00',
      lines: [{ service_type_code: 'hot_water', description: 'ТЭ на ГВС', amount: '100.00' }],
    } })
    await user.clear(screen.getByLabelText('Название строки в квитанции'))
    await user.type(screen.getByLabelText('Название строки в квитанции'), '  Подогрев воды  ')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(postCalls()[0][1]?.json).toMatchObject({ lines: [
      { service_type_code: 'hot_water', description: 'Подогрев воды', amount: '100.00' },
    ] })
  })

  it('месяц по умолчанию следует за концом периода, ручной выбор можно сбросить', async () => {
    const { user, props } = await readyForm()
    await fillRequired(user)
    const month = screen.getByLabelText('Месяц учёта')
    expect(month).toHaveValue('2026-10')
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-11-14' } })
    expect(month).toHaveValue('2026-11')
    fireEvent.change(month, { target: { value: '2026-09' } })
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-12-14' } })
    expect(month).toHaveValue('2026-09')
    await user.click(screen.getByRole('button', { name: 'По месяцу окончания' }))
    expect(month).toHaveValue('2026-12')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(postCalls()[0][1]?.json).toMatchObject({ accounting_month: undefined })
  })

  it('отправляет вручную выбранный месяц первым числом', async () => {
    const { user, props } = await readyForm()
    await fillRequired(user)
    fireEvent.change(screen.getByLabelText('Месяц учёта'), { target: { value: '2026-09' } })
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(postCalls()[0][1]?.json).toMatchObject({ accounting_month: '2026-09-01' })
  })
})

describe('Подтверждение и ошибки отправки', () => {
  it('ожидает разрешения на подтверждение и сохраняет введённые значения', async () => {
    const { user, props, rerender } = await readyForm({ canSubmit: false, submitLabel: 'Подтвердить' })
    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Подтвердить' }))
    expect(postCalls()).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Подтвердить' })).toBeDisabled()
    rerender(<AccrualCreateForm {...props} canSubmit />)
    await user.click(screen.getByRole('button', { name: 'Подтвердить' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
  })

  it('блокирует повторную отправку и редактирование на время запроса', async () => {
    const { user, props } = await readyForm()
    await fillRequired(user)
    let resolve!: (value: unknown) => void
    request.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    await user.dblClick(screen.getByRole('button', { name: 'Сохранить' }))
    expect(postCalls()).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Сохраняем…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeDisabled()
    expect(screen.getByLabelText('Начислено, ₽')).toBeDisabled()
    expect(props.onCreated).not.toHaveBeenCalled()
    await act(async () => { resolve({}) })
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
  })

  it.each([401, 404])('передаёт ошибку %s родительской странице', async (status) => {
    const { user, props } = await readyForm()
    await fillRequired(user)
    request.mockRejectedValueOnce(new ApiError(status, 'Ошибка доступа'))
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(status === 401 ? props.onUnauthorized : props.onNotFound).toHaveBeenCalledOnce())
    expect(props.onCreated).not.toHaveBeenCalled()
  })

  it.each([
    [new ApiError(403, 'Недостаточно прав'), 'Недостаточно прав'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('показывает ошибку сервера и позволяет повторить отправку', async (error, message) => {
    const { user, props } = await readyForm()
    await fillRequired(user)
    request.mockRejectedValueOnce(error)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('100')
    expect(props.onCreated).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('отмена уведомляет страницу и не отправляет начисление', async () => {
    const { user, props } = await readyForm()
    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(props.onClose).toHaveBeenCalledOnce()
    expect(postCalls()).toHaveLength(0)
  })
})
