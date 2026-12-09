import type { ComponentProps } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, apiRequest, hasAccessToken, setAccessToken } from '../src/api/client'
import type { Accrual } from '../src/api/accruals'
import type { PropertySummary } from '../src/api/properties'
import AccrualDeleteButton from '../src/pages/AccrualDeleteButton'
import PropertyPage from '../src/pages/PropertyPage'

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>()
  return { ...actual, apiRequest: vi.fn() }
})

const request = vi.mocked(apiRequest)
const remove = vi.fn<() => Promise<void>>()
const save = vi.fn<() => Promise<Accrual>>()
const load = vi.fn<() => Promise<Accrual[]>>()
let role: PropertySummary['role']
const periodTitle = '01.10.2026 — 31.10.2026'

function accrual(overrides: Partial<Accrual> = {}): Accrual {
  return {
    id: 11, period_start: '2026-10-01', period_end: '2026-10-31', accounting_month: '2026-10-01',
    total_amount: '100.00', unallocated_amount: '50.00', notes: null,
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
  role = 'owner'
  setAccessToken('test-access-token')
  remove.mockReset().mockResolvedValue(undefined)
  save.mockReset().mockResolvedValue(accrual())
  load.mockReset().mockResolvedValue([accrual()])
  request.mockReset().mockImplementation(async (path, options) => {
    if (path === '/properties/7' && !options?.method) {
      return { id: 7, owner_id: 1, name: 'Тестовый объект', address: 'Тестовый адрес', role, created_at: '2026-10-01' }
    }
    if (path === '/service-types' && !options?.method) {
      return [{ code: 'hot_water', name: 'Горячая вода' }, { code: 'cold_water', name: 'Холодная вода' }]
    }
    if (path === '/properties/7/accruals' && !options?.method) return load()
    if (path === '/properties/7/accruals/11' && options?.method === 'PUT') return save()
    if (path === '/properties/7/accruals/11' && options?.method === 'DELETE') return remove()
    throw new Error(`Непредусмотренный запрос: ${options?.method ?? 'GET'} ${path}`)
  })
})

afterEach(() => setAccessToken(null))

type DeleteProps = ComponentProps<typeof AccrualDeleteButton>

function renderDelete() {
  const user = userEvent.setup()
  const props: DeleteProps = { propertyId: 7, accrualId: 11, onDeleted: vi.fn(), onUnauthorized: vi.fn() }
  return { ...render(<AccrualDeleteButton {...props} />), user, props }
}

async function openDelete() {
  const view = renderDelete()
  await view.user.click(screen.getByRole('button', { name: 'Удалить' }))
  return view
}

async function readyPage() {
  const user = userEvent.setup()
  const view = render(
    <MemoryRouter initialEntries={['/properties/7']}>
      <Routes>
        <Route path="/properties/:propertyId" element={<PropertyPage />} />
      </Routes>
    </MemoryRouter>,
  )
  const heading = await screen.findByRole('heading', { name: periodTitle })
  return { ...view, user, card: heading.closest('li')! }
}

describe('Подтверждение удаления начисления', () => {
  it('требует подтверждения и позволяет отменить удаление без запроса', async () => {
    const { user, props } = await openDelete()
    expect(screen.getByText('Удалить это начисление вместе с разбивкой по услугам?')).toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.getByRole('button', { name: 'Удалить' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Удалить начисление' })).not.toBeInTheDocument()
    expect(props.onDeleted).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('удаляет нужное начисление и уведомляет страницу только после ответа', async () => {
    const { user, props } = await openDelete()
    await user.click(screen.getByRole('button', { name: 'Удалить начисление' }))
    await waitFor(() => expect(props.onDeleted).toHaveBeenCalledOnce())
    expect(request).toHaveBeenCalledExactlyOnceWith('/properties/7/accruals/11', { method: 'DELETE' })
    expect(props.onUnauthorized).not.toHaveBeenCalled()
  })

  it('блокирует повторное удаление и отмену во время запроса', async () => {
    const pending = deferred<void>()
    remove.mockReturnValueOnce(pending.promise)
    const { user, props } = await openDelete()
    await user.dblClick(screen.getByRole('button', { name: 'Удалить начисление' }))
    expect(remove).toHaveBeenCalledOnce()
    expect(props.onDeleted).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Удаляем…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeDisabled()
    await act(async () => { pending.resolve(undefined) })
    await waitFor(() => expect(props.onDeleted).toHaveBeenCalledOnce())
  })

  it('при 401 вызывает обработчик авторизации без сообщения об успешном удалении', async () => {
    remove.mockRejectedValueOnce(new ApiError(401, 'Требуется вход'))
    const { user, props } = await openDelete()
    await user.click(screen.getByRole('button', { name: 'Удалить начисление' }))
    await waitFor(() => expect(props.onUnauthorized).toHaveBeenCalledOnce())
    expect(props.onDeleted).not.toHaveBeenCalled()
  })

  it('при 404 считает начисление уже удалённым и просит обновить список', async () => {
    remove.mockRejectedValueOnce(new ApiError(404, 'Начисление не найдено'))
    const { user, props } = await openDelete()
    await user.click(screen.getByRole('button', { name: 'Удалить начисление' }))
    await waitFor(() => expect(props.onDeleted).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(props.onUnauthorized).not.toHaveBeenCalled()
  })

  it.each([
    [new ApiError(403, 'Удаление запрещено'), 'Удаление запрещено'],
    [new ApiError(503, 'Сервис недоступен'), 'Сервис недоступен'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('показывает ошибку и позволяет повторить удаление', async (error, message) => {
    remove.mockRejectedValueOnce(error)
    const { user, props } = await openDelete()
    await user.click(screen.getByRole('button', { name: 'Удалить начисление' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(props.onDeleted).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Удалить начисление' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Удалить начисление' }))
    await waitFor(() => expect(props.onDeleted).toHaveBeenCalledOnce())
    expect(remove).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('отмена после ошибки очищает сообщение перед новым подтверждением', async () => {
    remove.mockRejectedValueOnce(new ApiError(503, 'Сервис недоступен'))
    const { user, props } = await openDelete()
    await user.click(screen.getByRole('button', { name: 'Удалить начисление' }))
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    await user.click(screen.getByRole('button', { name: 'Удалить' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(remove).toHaveBeenCalledOnce()
    expect(props.onDeleted).not.toHaveBeenCalled()
  })
})

describe('Связь действий с настоящей страницей объекта', () => {
  it.each(['owner', 'editor', 'reader'] as const)('показывает действия над карточкой в соответствии с ролью %s', async (userRole) => {
    role = userRole
    const { card } = await readyPage()
    if (userRole === 'reader') {
      expect(within(card).queryByRole('button', { name: 'Редактировать' })).not.toBeInTheDocument()
      expect(within(card).queryByRole('button', { name: 'Удалить' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Добавить начисление' })).not.toBeInTheDocument()
    } else {
      expect(within(card).getByRole('button', { name: 'Редактировать' })).toBeInTheDocument()
      expect(within(card).getByRole('button', { name: 'Удалить' })).toBeInTheDocument()
    }
    expect(save).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('после редактирования перезагружает карточку с новой суммой, разбивкой и остатком', async () => {
    const original = accrual()
    const updated = accrual({
      total_amount: '150.00', unallocated_amount: '80.00',
      lines: [{ ...original.lines[0], amount: '40.00' }, original.lines[1]],
    })
    load.mockResolvedValueOnce([original]).mockResolvedValueOnce([updated])
    save.mockResolvedValueOnce(updated)
    const { user, card } = await readyPage()
    await user.click(within(card).getByRole('button', { name: 'Редактировать' }))
    await screen.findByRole('button', { name: 'Добавить услугу' })
    await user.clear(screen.getByLabelText('Начислено, ₽'))
    await user.type(screen.getByLabelText('Начислено, ₽'), '150')
    await user.clear(screen.getAllByLabelText('Сумма, ₽')[0])
    await user.type(screen.getAllByLabelText('Сумма, ₽')[0], '40')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(card).not.toBeInTheDocument())
    const newCard = (await screen.findByRole('heading', { name: periodTitle })).closest('li')!
    expect(within(newCard).getByText(/150,00\s*₽/)).toBeInTheDocument()
    expect(within(newCard).getByText(/70,00\s*₽/)).toBeInTheDocument()
    expect(within(newCard).getByText(/^Без разбивки/)).toHaveTextContent(/80,00\s*₽/)
    expect(load).toHaveBeenCalledTimes(2)
    await user.click(within(newCard).getByRole('button', { name: 'Редактировать' }))
    await screen.findByRole('button', { name: 'Добавить услугу' })
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('150.00')
    expect(screen.getAllByLabelText('Сумма, ₽')[0]).toHaveValue('40.00')
  })

  it('после удаления убирает только выбранную карточку, сохраняя другое начисление', async () => {
    const other = accrual({
      id: 12, period_start: '2026-09-01', period_end: '2026-09-30', accounting_month: '2026-09-01',
      lines: [], total_amount: '200.00', unallocated_amount: '200.00',
    })
    load.mockResolvedValueOnce([accrual(), other]).mockResolvedValueOnce([other])
    const { user, card } = await readyPage()
    await user.click(within(card).getByRole('button', { name: 'Удалить' }))
    await user.click(within(card).getByRole('button', { name: 'Удалить начисление' }))
    await waitFor(() => expect(card).not.toBeInTheDocument())
    expect(await screen.findByRole('heading', { name: '01.09.2026 — 30.09.2026' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: periodTitle })).not.toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenCalledWith('/properties/7/accruals/11', { method: 'DELETE' })
  })

  it('после 404 при удалении последнего начисления показывает пустую историю', async () => {
    load.mockResolvedValueOnce([accrual()]).mockResolvedValueOnce([])
    remove.mockRejectedValueOnce(new ApiError(404, 'Начисление не найдено'))
    const { user, card } = await readyPage()
    await user.click(within(card).getByRole('button', { name: 'Удалить' }))
    await user.click(within(card).getByRole('button', { name: 'Удалить начисление' }))
    expect(await screen.findByText('Начислений пока нет.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it.each(['edit', 'delete'] as const)('при 401 во время %s скрывает объект и предлагает вход', async (operation) => {
    const error = new ApiError(401, 'Требуется вход')
    if (operation === 'edit') save.mockRejectedValueOnce(error)
    else remove.mockRejectedValueOnce(error)
    const { user, card } = await readyPage()
    if (operation === 'edit') {
      await user.click(within(card).getByRole('button', { name: 'Редактировать' }))
      await screen.findByRole('button', { name: 'Добавить услугу' })
      await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    } else {
      await user.click(within(card).getByRole('button', { name: 'Удалить' }))
      await user.click(within(card).getByRole('button', { name: 'Удалить начисление' }))
    }
    expect(await screen.findByRole('link', { name: 'Войти' })).toBeInTheDocument()
    expect(hasAccessToken()).toBe(false)
    expect(screen.queryByRole('heading', { name: periodTitle })).not.toBeInTheDocument()
    expect(load).toHaveBeenCalledOnce()
  })
})
