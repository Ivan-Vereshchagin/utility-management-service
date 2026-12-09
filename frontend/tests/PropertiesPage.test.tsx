import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, apiRequest, hasAccessToken, setAccessToken } from '../src/api/client'
import type { PropertySummary } from '../src/api/properties'
import PropertiesPage from '../src/pages/PropertiesPage'

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>()
  return { ...actual, apiRequest: vi.fn() }
})

const request = vi.mocked(apiRequest)
const load = vi.fn<() => Promise<PropertySummary[]>>()
const create = vi.fn<() => Promise<PropertySummary>>()
const redeem = vi.fn<() => Promise<PropertySummary>>()
const logout = vi.fn<() => Promise<void>>()
const code = 'ABCDEF0123456789ABCDEF01'

function property(id = 7, overrides: Partial<PropertySummary> = {}): PropertySummary {
  return {
    id, owner_id: 1, address: `Тестовая улица, д. ${id}`, name: null,
    created_at: '2026-10-01T00:00:00Z', role: 'owner', ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  setAccessToken('test-access-token')
  load.mockReset().mockResolvedValue([])
  create.mockReset().mockResolvedValue(property())
  redeem.mockReset().mockResolvedValue(property(7, { role: 'reader' }))
  logout.mockReset().mockResolvedValue(undefined)
  request.mockReset().mockImplementation(async (path, options) => {
    if (path === '/properties' && !options?.method) return load()
    if (path === '/properties' && options?.method === 'POST') return create()
    if (path === '/invitations/redeem' && options?.method === 'POST') return redeem()
    if (path === '/auth/logout' && options?.method === 'POST') return logout()
    throw new Error(`Непредусмотренный запрос: ${options?.method ?? 'GET'} ${path}`)
  })
})

afterEach(() => setAccessToken(null))

function renderPage() {
  const user = userEvent.setup()
  const view = render(
    <MemoryRouter initialEntries={['/properties']}>
      <Routes>
        <Route path="/properties" element={<PropertiesPage />} />
        <Route path="/login" element={<h1>Страница входа после выхода</h1>} />
        <Route path="/properties/:propertyId" element={<h1>Страница выбранного объекта</h1>} />
      </Routes>
    </MemoryRouter>,
  )
  return { ...view, user }
}

async function readyPage() {
  const view = renderPage()
  await screen.findByRole('button', { name: 'Добавить объект' })
  return view
}

async function openCreate() {
  const view = await readyPage()
  await view.user.click(screen.getByRole('button', { name: 'Добавить объект' }))
  return view
}

async function openJoin() {
  const view = await readyPage()
  await view.user.click(screen.getByRole('button', { name: 'Присоединиться по коду' }))
  return view
}

describe('Список объектов', () => {
  it('без входа не обращается к API и предлагает авторизацию', () => {
    setAccessToken(null)
    renderPage()
    expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login')
    expect(screen.queryByRole('button', { name: 'Добавить объект' })).not.toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()
  })

  it('показывает ожидание загрузки, затем пустой список и счётчик', async () => {
    const pending = deferred<PropertySummary[]>()
    load.mockReturnValueOnce(pending.promise)
    renderPage()
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем объекты')
    expect(screen.queryByRole('button', { name: 'Добавить объект' })).not.toBeInTheDocument()
    await act(async () => { pending.resolve([]) })
    expect(await screen.findByRole('heading', { name: 'Объектов: 0' })).toBeInTheDocument()
    expect(screen.getByText('Объектов пока нет.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Адрес')).not.toBeInTheDocument()
  })

  it('отображает названия, адреса, роли и переход к выбранному объекту', async () => {
    load.mockResolvedValueOnce([
      property(1, { name: 'Квартира' }), property(2, { role: 'editor' }), property(3, { role: 'reader' }),
    ])
    const { user } = await readyPage()
    expect(screen.getByRole('heading', { name: 'Объектов: 3' })).toBeInTheDocument()
    expect(screen.getByText('Тестовая улица, д. 1')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Квартира' })).toHaveAttribute('href', '/properties/1')
    expect(screen.getByRole('link', { name: 'Тестовая улица, д. 2' })).toHaveAttribute('href', '/properties/2')
    for (const role of ['Владелец', 'Редактор', 'Читатель']) expect(screen.getByText(role)).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Квартира' }))
    expect(screen.getByRole('heading', { name: 'Страница выбранного объекта' })).toBeInTheDocument()
  })

  it.each([
    [new ApiError(503, 'Список недоступен'), 'Список недоступен'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('повторяет загрузку после ошибки', async (error, message) => {
    load.mockRejectedValueOnce(error)
    const { user } = renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByRole('heading', { name: 'Объектов: 0' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it.each(['load', 'create', 'redeem'] as const)('при 401 во время %s удаляет токен и скрывает действия', async (operation) => {
    const failure = new ApiError(401, 'Требуется вход')
    if (operation === 'load') load.mockRejectedValueOnce(failure)
    else if (operation === 'create') create.mockRejectedValueOnce(failure)
    else redeem.mockRejectedValueOnce(failure)
    const { user } = renderPage()
    if (operation !== 'load') {
      await screen.findByRole('button', { name: 'Добавить объект' })
      if (operation === 'create') {
        await user.click(screen.getByRole('button', { name: 'Добавить объект' }))
        await user.type(screen.getByLabelText('Адрес'), 'Тестовый адрес')
        await user.click(screen.getByRole('button', { name: 'Сохранить' }))
      } else {
        await user.click(screen.getByRole('button', { name: 'Присоединиться по коду' }))
        await user.type(screen.getByLabelText('Код приглашения'), code)
        await user.click(screen.getByRole('button', { name: 'Присоединиться' }))
      }
    }
    expect(await screen.findByRole('link', { name: 'Войти' })).toBeInTheDocument()
    expect(hasAccessToken()).toBe(false)
    expect(screen.queryByRole('button', { name: 'Добавить объект' })).not.toBeInTheDocument()
  })
})

describe('Создание объекта', () => {
  it('не отправляет пустой адрес и адрес из пробелов', async () => {
    const { user } = await openCreate()
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByLabelText('Адрес')).toBeInvalid()
    await user.type(screen.getByLabelText('Адрес'), '   ')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Укажите адрес')
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    ['   ', null], ['  Квартира  ', 'Квартира'],
  ])('создаёт объект с необязательным названием %j и обновляет список', async (name, expected) => {
    create.mockResolvedValueOnce(property(7, { name: expected }))
    const { user } = await openCreate()
    await user.type(screen.getByLabelText('Адрес'), '  Тестовая улица, д. 7  ')
    await user.type(screen.getByLabelText('Название (необязательно)'), name)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await screen.findByRole('heading', { name: 'Объектов: 1' })
    expect(request).toHaveBeenCalledWith('/properties', {
      method: 'POST', json: { address: 'Тестовая улица, д. 7', name: expected },
    })
    expect(screen.getByRole('link', { name: expected ?? 'Тестовая улица, д. 7' })).toHaveAttribute('href', '/properties/7')
    expect(screen.queryByLabelText('Адрес')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Добавить объект' }))
    expect(screen.getByLabelText('Адрес')).toHaveValue('')
    expect(screen.getByLabelText('Название (необязательно)')).toHaveValue('')
  })

  it('сохраняет существующие карточки при добавлении объекта', async () => {
    load.mockResolvedValueOnce([property(1)])
    const { user } = await openCreate()
    await user.type(screen.getByLabelText('Адрес'), property().address)
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await screen.findByRole('heading', { name: 'Объектов: 2' })
    expect(screen.getByRole('link', { name: property(1).address })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: property(7).address })).toBeInTheDocument()
  })

  it('блокирует повторное создание, отмену, переключение форм и выход до ответа', async () => {
    const pending = deferred<PropertySummary>()
    create.mockReturnValueOnce(pending.promise)
    const { user } = await openCreate()
    await user.type(screen.getByLabelText('Адрес'), 'Тестовый адрес')
    await user.dblClick(screen.getByRole('button', { name: 'Сохранить' }))
    expect(create).toHaveBeenCalledOnce()
    for (const name of ['Сохраняем…', 'Отмена', 'Выйти', 'Присоединиться по коду']) {
      expect(screen.getByRole('button', { name })).toBeDisabled()
    }
    await act(async () => { pending.resolve(property()) })
    expect(await screen.findByRole('heading', { name: 'Объектов: 1' })).toBeInTheDocument()
  })

  it.each([
    [new ApiError(403, 'Создание запрещено'), 'Создание запрещено'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('оставляет введённые данные после ошибки и позволяет повторить создание', async (error, message) => {
    create.mockRejectedValueOnce(error)
    const { user } = await openCreate()
    await user.type(screen.getByLabelText('Адрес'), 'Тестовый адрес')
    await user.type(screen.getByLabelText('Название (необязательно)'), 'Квартира')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText('Адрес')).toHaveValue('Тестовый адрес')
    expect(screen.getByLabelText('Название (необязательно)')).toHaveValue('Квартира')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await screen.findByRole('heading', { name: 'Объектов: 1' })
    expect(create).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('отмена и переключение на приглашение очищают черновик создания', async () => {
    const { user } = await openCreate()
    await user.type(screen.getByLabelText('Адрес'), 'Черновой адрес')
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    await user.click(screen.getByRole('button', { name: 'Добавить объект' }))
    expect(screen.getByLabelText('Адрес')).toHaveValue('')
    await user.type(screen.getByLabelText('Название (необязательно)'), 'Черновик')
    await user.click(screen.getByRole('button', { name: 'Присоединиться по коду' }))
    expect(screen.queryByLabelText('Адрес')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Код приглашения')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Добавить объект' }))
    expect(screen.queryByLabelText('Код приглашения')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Название (необязательно)')).toHaveValue('')
    expect(create).not.toHaveBeenCalled()
  })
})

describe('Присоединение по приглашению', () => {
  it.each(['ABC', 'G'.repeat(24)])('отклоняет неподходящий код %s до отправки', async (invalidCode) => {
    const { user } = await openJoin()
    await user.click(screen.getByRole('button', { name: 'Присоединиться' }))
    expect(screen.getByLabelText('Код приглашения')).toBeInvalid()
    await user.type(screen.getByLabelText('Код приглашения'), invalidCode)
    await user.click(screen.getByRole('button', { name: 'Присоединиться' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Код должен содержать 24 шестнадцатеричных символа')
    expect(redeem).not.toHaveBeenCalled()
  })

  it('нормализует код и показывает первый объект, закрывая обе формы', async () => {
    const { user } = await openJoin()
    await user.type(screen.getByLabelText('Код приглашения'), '  abcd-ef01 2345-6789 abcd-ef01  ')
    await user.click(screen.getByRole('button', { name: 'Присоединиться' }))
    await screen.findByRole('heading', { name: 'Объектов: 1' })
    expect(request).toHaveBeenCalledWith('/invitations/redeem', { method: 'POST', json: { code } })
    expect(screen.getByText('Читатель')).toBeInTheDocument()
    expect(screen.queryByLabelText('Код приглашения')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Адрес')).not.toBeInTheDocument()
  })

  it('добавляет объект в существующий список в порядке идентификаторов', async () => {
    load.mockResolvedValueOnce([property(10)])
    const { user } = await openJoin()
    await user.type(screen.getByLabelText('Код приглашения'), code)
    await user.click(screen.getByRole('button', { name: 'Присоединиться' }))
    await screen.findByRole('heading', { name: 'Объектов: 2' })
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href')))
      .toEqual(['/properties/7', '/properties/10'])
  })

  it.each([
    [new ApiError(404, 'Код приглашения недействителен'), 'Код приглашения недействителен'],
    [new ApiError(409, 'У вас уже есть доступ к объекту'), 'У вас уже есть доступ к объекту'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('показывает ошибку присоединения и позволяет повторить запрос', async (error, message) => {
    redeem.mockRejectedValueOnce(error)
    const { user } = await openJoin()
    await user.type(screen.getByLabelText('Код приглашения'), code)
    await user.click(screen.getByRole('button', { name: 'Присоединиться' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('heading', { name: 'Объектов: 0' })).toBeInTheDocument()
    expect(screen.getByLabelText('Код приглашения')).toHaveValue(code)
    await user.click(screen.getByRole('button', { name: 'Присоединиться' }))
    await screen.findByRole('heading', { name: 'Объектов: 1' })
    expect(redeem).toHaveBeenCalledTimes(2)
  })

  it('блокирует повторное присоединение и отмену во время запроса', async () => {
    const pending = deferred<PropertySummary>()
    redeem.mockReturnValueOnce(pending.promise)
    const { user } = await openJoin()
    await user.type(screen.getByLabelText('Код приглашения'), code)
    await user.dblClick(screen.getByRole('button', { name: 'Присоединиться' }))
    expect(redeem).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Присоединяемся…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeDisabled()
    await act(async () => { pending.resolve(property()) })
    await screen.findByRole('heading', { name: 'Объектов: 1' })
  })

  it('отмена закрывает форму и очищает код и ошибку', async () => {
    const { user } = await openJoin()
    await user.type(screen.getByLabelText('Код приглашения'), 'ABC')
    await user.click(screen.getByRole('button', { name: 'Присоединиться' }))
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByLabelText('Код приглашения')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Присоединиться по коду' }))
    expect(screen.getByLabelText('Код приглашения')).toHaveValue('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(redeem).not.toHaveBeenCalled()
  })
})

describe('Выход из аккаунта', () => {
  it('ожидает ответ logout, затем удаляет access-токен и открывает вход', async () => {
    const pending = deferred<void>()
    logout.mockReturnValueOnce(pending.promise)
    const { user } = await readyPage()
    await user.dblClick(screen.getByRole('button', { name: 'Выйти' }))
    expect(logout).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Выходим…' })).toBeDisabled()
    expect(hasAccessToken()).toBe(true)
    await act(async () => { pending.resolve(undefined) })
    await screen.findByRole('heading', { name: 'Страница входа после выхода' })
    expect(hasAccessToken()).toBe(false)
    expect(request).toHaveBeenCalledWith('/auth/logout', { method: 'POST' })
  })

  it.each([
    [new ApiError(503, 'Выход недоступен'), 'Выход недоступен'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('после ошибки выхода оставляет доступ и позволяет повторить запрос', async (error, message) => {
    logout.mockRejectedValueOnce(error)
    const { user } = await readyPage()
    await user.click(screen.getByRole('button', { name: 'Выйти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(hasAccessToken()).toBe(true)
    expect(screen.getByRole('button', { name: 'Выйти' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Выйти' }))
    await screen.findByRole('heading', { name: 'Страница входа после выхода' })
    expect(logout).toHaveBeenCalledTimes(2)
  })
})
