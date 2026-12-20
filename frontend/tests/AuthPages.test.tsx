import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { apiRequest, hasAccessToken, setAccessToken } from '../src/api/client'
import LoginPage from '../src/pages/LoginPage'
import RegisterPage from '../src/pages/RegisterPage'

const fetchMock = vi.fn<typeof fetch>()
const email = 'tester@example.com'
const password = 'Test-password-123'
const accessToken = 'test-access-token'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  })
}

function loginResponse() {
  return jsonResponse({ access_token: accessToken, token_type: 'bearer' })
}

function registerResponse() {
  return jsonResponse({ id: 1, email, created_at: '2026-10-01T00:00:00Z' }, 201)
}

function deferredResponse() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  setAccessToken(null)
  fetchMock.mockReset().mockImplementation(async () => loginResponse())
  // API-клиент настоящий; запросы перехватываются до обращения к сети.
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => setAccessToken(null))

function PropertiesDestination() {
  const navigate = useNavigate()
  return <>
    <h1>Список объектов после входа</h1>
    <button type="button" onClick={() => navigate(-1)}>Назад в истории</button>
  </>
}

function renderAuth(path = '/login') {
  const user = userEvent.setup()
  const view = render(
    <MemoryRouter initialEntries={['/before-auth', path]}>
      <Routes>
        <Route path="/before-auth" element={<h1>Страница до авторизации</h1>} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/properties" element={<PropertiesDestination />} />
      </Routes>
    </MemoryRouter>,
  )
  return { ...view, user }
}

type User = ReturnType<typeof userEvent.setup>

async function fillCredentials(user: User, secret = password) {
  await user.type(screen.getByLabelText('Email'), email)
  await user.type(screen.getByLabelText('Пароль'), secret)
}

async function fillRegistration(user: User) {
  await fillCredentials(user)
  await user.type(screen.getByLabelText('Повторите пароль'), password)
}

function expectPost(path: string, body: unknown) {
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [url, options] = fetchMock.mock.calls[0]
  expect(url).toBe(`/api${path}`)
  expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin' })
  expect(JSON.parse(options!.body as string)).toEqual(body)
  const headers = new Headers(options!.headers)
  expect(headers.get('Content-Type')).toBe('application/json')
  expect(headers.get('Accept')).toBe('application/json')
  expect(headers.has('Authorization')).toBe(false)
}

describe('Форма входа', () => {
  it('переходит к регистрации по ссылке без запроса к серверу', async () => {
    const { user } = renderAuth()
    await user.click(screen.getByRole('link', { name: 'Создать аккаунт' }))
    expect(screen.getByRole('heading', { name: 'Регистрация' })).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('при существующем access-токене сразу открывает объекты', async () => {
    setAccessToken('existing-test-token')
    renderAuth()
    expect(await screen.findByRole('heading', { name: 'Список объектов после входа' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Создать аккаунт' })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('не отправляет пустые обязательные поля', async () => {
    const { user } = renderAuth()
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    expect(screen.getByLabelText('Email')).toBeInvalid()
    expect(screen.getByLabelText('Пароль')).toBeInvalid()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('не отправляет некорректный email', async () => {
    const { user } = renderAuth()
    await user.type(screen.getByLabelText('Email'), 'не-email')
    await user.type(screen.getByLabelText('Пароль'), password)
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    expect(screen.getByLabelText('Email')).toBeInvalid()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('передаёт email и неизменённый пароль, сохраняет токен и заменяет страницу в истории', async () => {
    const { user } = renderAuth()
    const secret = '  пароль с пробелами  '
    await user.type(screen.getByLabelText('Email'), `  ${email}  `)
    await user.type(screen.getByLabelText('Пароль'), secret)
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await screen.findByRole('heading', { name: 'Список объектов после входа' })
    expectPost('/auth/login', { email, password: secret })
    expect(hasAccessToken()).toBe(true)
    expect(screen.queryByLabelText('Пароль')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Создать аккаунт' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Назад в истории' }))
    expect(await screen.findByRole('heading', { name: 'Страница до авторизации' })).toBeInTheDocument()
  })

  it('использует полученный access-токен в следующем запросе API', async () => {
    const { user } = renderAuth()
    await fillCredentials(user)
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await screen.findByRole('heading', { name: 'Список объектов после входа' })
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'ok' }))
    await apiRequest('/health')
    const [url, options] = fetchMock.mock.calls[1]
    expect(url).toBe('/api/health')
    expect(new Headers(options!.headers).get('Authorization')).toBe(`Bearer ${accessToken}`)
  })

  it('блокирует повторный клик до завершения входа', async () => {
    const pending = deferredResponse()
    fetchMock.mockReturnValueOnce(pending.promise)
    const { user } = renderAuth()
    await fillCredentials(user)
    await user.dblClick(screen.getByRole('button', { name: 'Войти' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Входим…' })).toBeDisabled()
    expect(hasAccessToken()).toBe(false)
    expect(screen.queryByRole('heading', { name: 'Список объектов после входа' })).not.toBeInTheDocument()
    await act(async () => { pending.resolve(loginResponse()) })
    expect(await screen.findByRole('heading', { name: 'Список объектов после входа' })).toBeInTheDocument()
  })

  it.each([
    [401, 'Неверный email или пароль'],
    [503, 'Сервис временно недоступен'],
  ])('показывает ошибку %i и позволяет повторить вход без потери полей', async (status, detail) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail }, status))
    const { user } = renderAuth()
    await fillCredentials(user)
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(detail)
    expect(hasAccessToken()).toBe(false)
    expect(screen.getByLabelText('Email')).toHaveValue(email)
    expect(screen.getByLabelText('Пароль')).toHaveValue(password)
    expect(screen.getByRole('button', { name: 'Войти' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    await screen.findByRole('heading', { name: 'Список объектов после входа' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('сообщает об ошибке сети и остаётся на форме входа', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { user } = renderAuth()
    await fillCredentials(user)
    await user.click(screen.getByRole('button', { name: 'Войти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось связаться с сервером')
    expect(screen.getByRole('button', { name: 'Войти' })).toBeEnabled()
    expect(hasAccessToken()).toBe(false)
  })
})

describe('Форма регистрации', () => {
  beforeEach(() => {
    fetchMock.mockImplementation(async () => registerResponse())
  })

  it('переходит к форме входа по ссылке без обращения к серверу', async () => {
    const { user } = renderAuth('/register')
    await user.click(screen.getByRole('link', { name: 'Войти' }))
    expect(screen.getByRole('heading', { name: 'Вход' })).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('не отправляет пустые обязательные поля', async () => {
    const { user } = renderAuth('/register')
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(screen.getByLabelText('Email')).toBeInvalid()
    expect(screen.getByLabelText('Пароль')).toBeInvalid()
    expect(screen.getByLabelText('Повторите пароль')).toBeInvalid()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('не отправляет некорректный email', async () => {
    const { user } = renderAuth('/register')
    await user.type(screen.getByLabelText('Email'), 'не-email')
    await user.type(screen.getByLabelText('Пароль'), password)
    await user.type(screen.getByLabelText('Повторите пароль'), password)
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(screen.getByLabelText('Email')).toBeInvalid()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('проверяет совпадение паролей и разрешает регистрацию после исправления', async () => {
    const { user } = renderAuth('/register')
    await fillCredentials(user)
    await user.type(screen.getByLabelText('Повторите пароль'), 'Другой-пароль-123')
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Пароли не совпадают')
    expect(fetchMock).not.toHaveBeenCalled()
    await user.clear(screen.getByLabelText('Повторите пароль'))
    await user.type(screen.getByLabelText('Повторите пароль'), password)
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(await screen.findByRole('status')).toHaveTextContent(`Аккаунт ${email} создан.`)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expectPost('/auth/register', { email, password })
  })

  it('отправляет только email и пароль, показывает email из ответа и не выполняет автоматический вход', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 1, email: 'normalized@example.com', created_at: '2026-10-01' }, 201))
    const { user } = renderAuth('/register')
    const secret = '  Пароль с пробелами  '
    await user.type(screen.getByLabelText('Email'), `  ${email}  `)
    await user.type(screen.getByLabelText('Пароль'), secret)
    await user.type(screen.getByLabelText('Повторите пароль'), secret)
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Аккаунт normalized@example.com создан.')
    expectPost('/auth/register', { email, password: secret })
    expect(hasAccessToken()).toBe(false)
    expect(screen.queryByLabelText('Пароль')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Повторите пароль')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Войти' })).toBeInTheDocument()
  })

  it('блокирует повторный клик во время создания аккаунта', async () => {
    const pending = deferredResponse()
    fetchMock.mockReturnValueOnce(pending.promise)
    const { user } = renderAuth('/register')
    await fillRegistration(user)
    await user.dblClick(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Создаём аккаунт…' })).toBeDisabled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    await act(async () => { pending.resolve(registerResponse()) })
    expect(await screen.findByRole('status')).toHaveTextContent(`Аккаунт ${email} создан.`)
  })

  it.each([
    [409, 'Такой email уже зарегистрирован'],
    [422, 'Пароль не соответствует требованиям'],
  ])('показывает ошибку %i и позволяет исправить данные и повторить запрос', async (status, detail) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail }, status))
    const { user } = renderAuth('/register')
    await fillRegistration(user)
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(detail)
    expect(screen.getByLabelText('Email')).toHaveValue(email)
    expect(screen.getByLabelText('Пароль')).toHaveValue(password)
    expect(screen.getByLabelText('Повторите пароль')).toHaveValue(password)
    expect(screen.getByRole('button', { name: 'Зарегистрироваться' })).toBeEnabled()
    expect(hasAccessToken()).toBe(false)
    await user.clear(screen.getByLabelText('Email'))
    await user.type(screen.getByLabelText('Email'), 'another@example.com')
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    await screen.findByRole('status')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[1][1]!.body as string))
      .toEqual({ email: 'another@example.com', password })
  })

  it('сообщает об ошибке сети и позволяет повторить регистрацию', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { user } = renderAuth('/register')
    await fillRegistration(user)
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось связаться с сервером')
    expect(screen.getByRole('button', { name: 'Зарегистрироваться' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Зарегистрироваться' }))
    expect(await screen.findByRole('status')).toHaveTextContent(`Аккаунт ${email} создан.`)
    expect(hasAccessToken()).toBe(false)
  })
})
