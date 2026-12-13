import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, apiRequest, hasAccessToken, setAccessToken } from '../src/api/client'
import type { PropertySummary } from '../src/api/properties'
import PropertyAccessPage from '../src/pages/PropertyAccessPage'

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>()
  return { ...actual, apiRequest: vi.fn() }
})

function invitation(
  id = 1, status: 'active' | 'expired' | 'accepted' | 'revoked' = 'active',
  email: string | null = null, invitedRole: 'reader' | 'editor' = 'reader',
) {
  return {
    id, role: invitedRole, status,
    created_at: '2026-10-01T00:00:00Z', expires_at: '2027-01-01T00:00:00Z',
    accepted_at: status === 'accepted' ? '2026-10-02T00:00:00Z' : null,
    accepted_by_email: email, revoked_at: status === 'revoked' ? '2026-10-02T00:00:00Z' : null,
  }
}

const member = { user_id: 2, email: 'member@example.com', role: 'editor' as const, joined_at: '2026-10-01T00:00:00Z' }
const issued = {
  id: 1, property_id: 7, role: 'reader', code: 'ABCDEF0123456789ABCDEF01',
  created_at: '2026-10-01T00:00:00Z', expires_at: '2027-01-01T00:00:00Z',
}
const request = vi.mocked(apiRequest)
const loadInvitations = vi.fn<() => Promise<ReturnType<typeof invitation>[]>>()
const loadMembers = vi.fn<() => Promise<(typeof member)[]>>()
const issue = vi.fn<() => Promise<typeof issued>>()
const revoke = vi.fn<() => Promise<void>>()
const remove = vi.fn<() => Promise<void>>()
let role: PropertySummary['role']

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  role = 'owner'
  setAccessToken('test-access-token')
  loadInvitations.mockReset().mockResolvedValue([])
  loadMembers.mockReset().mockResolvedValue([])
  issue.mockReset().mockResolvedValue(issued)
  revoke.mockReset().mockResolvedValue(undefined)
  remove.mockReset().mockResolvedValue(undefined)
  request.mockReset().mockImplementation(async (path, options) => {
    if (path === '/properties/7' && !options?.method) {
      return { id: 7, owner_id: 1, name: 'Тестовый объект', address: 'Тестовый адрес', role, created_at: '2026-10-01' }
    }
    if (path === '/properties/7/invitations' && !options?.method) return loadInvitations()
    if (path === '/properties/7/invitations' && options?.method === 'POST') return issue()
    if (path === '/properties/7/invitations/1' && options?.method === 'DELETE') return revoke()
    if (path === '/properties/7/members' && !options?.method) return loadMembers()
    if (path === '/properties/7/members/2' && options?.method === 'DELETE') return remove()
    throw new Error(`Непредусмотренный запрос: ${options?.method ?? 'GET'} ${path}`)
  })
})

afterEach(() => setAccessToken(null))

function renderPage() {
  const user = userEvent.setup()
  const view = render(
    <MemoryRouter initialEntries={['/properties/7/access']}>
      <Routes>
        <Route path="/properties/:propertyId/access" element={<PropertyAccessPage />} />
      </Routes>
    </MemoryRouter>,
  )
  return { ...view, user }
}

async function readyPage() {
  const view = renderPage()
  await screen.findByRole('button', { name: 'Создать код приглашения' })
  return view
}

async function openCreate() {
  const view = await readyPage()
  await view.user.click(screen.getByRole('button', { name: 'Создать код приглашения' }))
  return view
}

async function openRevoke() {
  const view = renderPage()
  await view.user.click(await screen.findByRole('button', { name: 'Отозвать' }))
  return view
}

describe('Доступ к разделу и создание приглашения', () => {
  it.each(['reader', 'editor'] as const)('не открывает управление доступом для роли %s', async (userRole) => {
    role = userRole
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Раздел доступен только владельцу')
    expect(loadInvitations).not.toHaveBeenCalled()
    expect(loadMembers).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Создать код приглашения' })).not.toBeInTheDocument()
  })

  it.each(['reader', 'editor'] as const)('выдаёт код с выбранной ролью %s и обновляет список', async (invitedRole) => {
    issue.mockResolvedValueOnce({ ...issued, role: invitedRole })
    loadInvitations.mockResolvedValueOnce([]).mockResolvedValueOnce([invitation(1, 'active', null, invitedRole)])
    const { user } = await openCreate()
    expect(screen.queryByRole('option', { name: 'Владелец' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Роль приглашённого'), invitedRole)
    await user.click(screen.getByRole('button', { name: 'Создать код' }))
    expect(await screen.findByText(issued.code)).toBeInTheDocument()
    expect(screen.getByText(`Код приглашения для роли «${invitedRole === 'reader' ? 'Читатель' : 'Редактор'}»:`)).toBeInTheDocument()
    expect(screen.getByText(/Сохраните код сейчас/)).toBeInTheDocument()
    expect(await screen.findByText('Активно')).toBeInTheDocument()
    expect(within(screen.getByRole('list')).getByText(invitedRole === 'reader' ? 'Читатель' : 'Редактор')).toBeInTheDocument()
    expect(loadInvitations).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenCalledWith('/properties/7/invitations', { method: 'POST', json: { role: invitedRole } })
    await user.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByText(issued.code)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Создать код приглашения' })).toBeInTheDocument()
  })

  it('копирует выданный код и предлагает ручное копирование при отказе браузера', async () => {
    const { user } = await openCreate()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
      .mockRejectedValueOnce(new Error('Доступ к буферу обмена запрещён'))
      .mockResolvedValueOnce(undefined)
    await user.click(screen.getByRole('button', { name: 'Создать код' }))
    const copy = await screen.findByRole('button', { name: 'Скопировать код' })
    await user.click(copy)
    expect(await screen.findByRole('alert')).toHaveTextContent('скопируйте вручную')
    expect(screen.getByText(issued.code)).toBeInTheDocument()
    await user.click(copy)
    expect(await screen.findByText('Код скопирован.')).toHaveAttribute('role', 'status')
    expect(writeText.mock.calls).toEqual([[issued.code], [issued.code]])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('ожидает ответ создания и блокирует повторную отправку и отмену', async () => {
    const pending = deferred<typeof issued>()
    issue.mockReturnValueOnce(pending.promise)
    const { user } = await openCreate()
    await user.dblClick(screen.getByRole('button', { name: 'Создать код' }))
    expect(issue).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Создаём…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeDisabled()
    expect(screen.queryByText(issued.code)).not.toBeInTheDocument()
    await act(async () => { pending.resolve(issued) })
    expect(await screen.findByText(issued.code)).toBeInTheDocument()
  })

  it.each([
    [new ApiError(403, 'Создание запрещено'), 'Создание запрещено'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('сохраняет роль после ошибки и позволяет повторить создание', async (error, message) => {
    issue.mockRejectedValueOnce(error)
    const { user } = await openCreate()
    await user.selectOptions(screen.getByLabelText('Роль приглашённого'), 'editor')
    await user.click(screen.getByRole('button', { name: 'Создать код' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText('Роль приглашённого')).toHaveValue('editor')
    await user.click(screen.getByRole('button', { name: 'Создать код' }))
    await screen.findByText(issued.code)
    expect(issue).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('отмена закрывает форму создания и сбрасывает ошибку', async () => {
    issue.mockRejectedValueOnce(new ApiError(503, 'Сервис недоступен'))
    const { user } = await openCreate()
    await user.click(screen.getByRole('button', { name: 'Создать код' }))
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByLabelText('Роль приглашённого')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Создать код приглашения' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(issue).toHaveBeenCalledOnce()
  })

  it.each([
    ['load', 401], ['load', 404], ['create', 401], ['create', 404],
  ] as const)('передаёт ошибку операции %s со статусом %i оболочке раздела', async (operation, status) => {
    const error = new ApiError(status, 'Ошибка доступа')
    if (operation === 'load') loadInvitations.mockRejectedValueOnce(error)
    else issue.mockRejectedValueOnce(error)
    const { user } = renderPage()
    if (operation === 'create') {
      await user.click(await screen.findByRole('button', { name: 'Создать код приглашения' }))
      await user.click(screen.getByRole('button', { name: 'Создать код' }))
    }
    if (status === 401) {
      expect(await screen.findByRole('link', { name: 'Войти' })).toBeInTheDocument()
      expect(hasAccessToken()).toBe(false)
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден')
    }
    expect(screen.queryByRole('button', { name: 'Создать код приглашения' })).not.toBeInTheDocument()
  })
})

describe('История и отзыв приглашений', () => {
  it('показывает пять приглашений, статусы и принявших пользователей, остальные раскрывает по кнопке', async () => {
    loadInvitations.mockResolvedValueOnce([
      invitation(1), invitation(2, 'expired'), invitation(3, 'accepted', 'reader@example.com'),
      invitation(4, 'revoked'), invitation(5, 'accepted'), invitation(6, 'accepted', 'sixth@example.com'),
    ])
    const { user } = await readyPage()
    await screen.findByText('Принял: reader@example.com')
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    for (const status of ['Активно', 'Истекло', 'Отозвано']) expect(screen.getByText(status)).toBeInTheDocument()
    expect(screen.getByText('Принял: аккаунт удалён')).toBeInTheDocument()
    expect(screen.queryByText('Принял: sixth@example.com')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Отозвать' })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Показать остальные (1)' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(6)
    expect(screen.getByText('Принял: sixth@example.com')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Скрыть старые' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
  })

  it('показывает ожидание загрузки истории и затем пустой список', async () => {
    const pending = deferred<ReturnType<typeof invitation>[]>()
    loadInvitations.mockReturnValueOnce(pending.promise)
    await readyPage()
    expect(screen.getByText('Загружаем приглашения…')).toHaveAttribute('role', 'status')
    await act(async () => { pending.resolve([]) })
    expect(await screen.findByText('Приглашений пока нет.')).toBeInTheDocument()
  })

  it.each([
    [new ApiError(503, 'История недоступна'), 'История недоступна'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('повторяет загрузку истории после ошибки', async (error, message) => {
    loadInvitations.mockRejectedValueOnce(error)
    const { user } = await readyPage()
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByText('Приглашений пока нет.')
    expect(loadInvitations).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('требует подтверждения отзыва, допускает отмену и обновляет статус после ответа', async () => {
    loadInvitations.mockResolvedValueOnce([invitation()]).mockResolvedValueOnce([invitation(1, 'revoked')])
    const pending = deferred<void>()
    revoke.mockReturnValueOnce(pending.promise)
    const { user } = await openRevoke()
    expect(revoke).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByText(/Код перестанет действовать/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Отозвать' }))
    await user.dblClick(screen.getByRole('button', { name: 'Отозвать код' }))
    expect(revoke).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Отзываем…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeDisabled()
    await act(async () => { pending.resolve(undefined) })
    expect(await screen.findByText('Отозвано')).toBeInTheDocument()
    expect(request).toHaveBeenCalledWith('/properties/7/invitations/1', { method: 'DELETE' })
    expect(loadInvitations).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: 'Отозвать' })).not.toBeInTheDocument()
  })

  it('при конфликте отзыва обновляет уже использованное приглашение', async () => {
    loadInvitations.mockResolvedValueOnce([invitation()])
      .mockResolvedValueOnce([invitation(1, 'accepted', 'reader@example.com')])
    revoke.mockRejectedValueOnce(new ApiError(409, 'Приглашение уже использовано'))
    const { user } = await openRevoke()
    await user.click(screen.getByRole('button', { name: 'Отозвать код' }))
    expect(await screen.findByText('Принял: reader@example.com')).toBeInTheDocument()
    expect(screen.getByText('Использовано')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Отозвать код' })).not.toBeInTheDocument()
  })

  it.each([
    [new ApiError(403, 'Отзыв запрещён'), 'Отзыв запрещён'],
    [new Error('connection lost'), 'Не удалось связаться с сервером'],
  ])('после ошибки отзыва сохраняет подтверждение и позволяет повторить запрос', async (error, message) => {
    loadInvitations.mockResolvedValueOnce([invitation()])
    revoke.mockRejectedValueOnce(error)
    const { user } = await openRevoke()
    await user.click(screen.getByRole('button', { name: 'Отозвать код' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    await user.click(screen.getByRole('button', { name: 'Отозвать код' }))
    await screen.findByText('Приглашений пока нет.')
    expect(revoke).toHaveBeenCalledTimes(2)
  })

  it.each([401, 404])('ошибка %i при отзыве закрывает недоступный раздел', async (status) => {
    loadInvitations.mockResolvedValueOnce([invitation()])
    revoke.mockRejectedValueOnce(new ApiError(status, 'Ошибка доступа'))
    const { user } = await openRevoke()
    await user.click(screen.getByRole('button', { name: 'Отозвать код' }))
    if (status === 401) {
      await screen.findByRole('link', { name: 'Войти' })
      expect(hasAccessToken()).toBe(false)
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден')
    }
  })
})

describe('Удаление совместного доступа', () => {
  it('удаляет только выбранного участника после подтверждения', async () => {
    loadMembers.mockResolvedValueOnce([member, { ...member, user_id: 3, email: 'other@example.com' }])
    const { user } = await readyPage()
    const row = (await screen.findByText(member.email)).closest('li')!
    await user.click(within(row).getByRole('button', { name: 'Удалить' }))
    expect(remove).not.toHaveBeenCalled()
    await user.click(within(row).getByRole('button', { name: 'Отмена' }))
    expect(remove).not.toHaveBeenCalled()
    await user.click(within(row).getByRole('button', { name: 'Удалить' }))
    await user.click(within(row).getByRole('button', { name: 'Удалить доступ' }))
    expect(screen.queryByText(member.email)).not.toBeInTheDocument()
    expect(screen.getByText('other@example.com')).toBeInTheDocument()
    expect(request).toHaveBeenCalledWith('/properties/7/members/2', { method: 'DELETE' })
  })

  it('при 404 обновляет список уже удалённых участников', async () => {
    loadMembers.mockResolvedValueOnce([member])
    remove.mockRejectedValueOnce(new ApiError(404, 'Участник не найден'))
    const { user } = await readyPage()
    await user.click(await screen.findByRole('button', { name: 'Удалить' }))
    await user.click(screen.getByRole('button', { name: 'Удалить доступ' }))
    expect(await screen.findByText('Участников пока нет.')).toBeInTheDocument()
    expect(loadMembers).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
