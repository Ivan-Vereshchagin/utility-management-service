import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AccessTokenResponse } from '../src/auth/session'

const fetchMock = vi.fn<typeof fetch>()
let client: typeof import('../src/api/client')
let restoreSession: typeof import('../src/auth/session')['restoreSession']

function tokenResponse() {
  return new Response(JSON.stringify({ access_token: 'restored-test-token', token_type: 'bearer' }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(async () => {
  // Каждый тест начинает отдельный запуск приложения с новым кешем восстановления.
  vi.resetModules()
  fetchMock.mockReset().mockImplementation(async () => tokenResponse())
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('navigator', {})
  client = await import('../src/api/client')
  const session = await import('../src/auth/session')
  restoreSession = session.restoreSession
})

afterEach(() => client.setAccessToken(null))

describe('Восстановление сессии при запуске', () => {
  it('без Web Locks запрашивает refresh и использует полученный access-токен', async () => {
    await expect(restoreSession()).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/auth/refresh')
    expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin' })
    expect(options!.body).toBeUndefined()
    expect(new Headers(options!.headers).has('Content-Type')).toBe(false)
    expect(client.hasAccessToken()).toBe(true)
    fetchMock.mockResolvedValueOnce(new Response('{"status":"ok"}', { status: 200 }))
    await client.getHealth()
    const headers = new Headers(fetchMock.mock.calls[1][1]!.headers)
    expect(headers.get('Authorization')).toBe('Bearer restored-test-token')
  })

  it('объединяет одновременные вызовы и сохраняет результат после завершения', async () => {
    const pending = deferred<Response>()
    fetchMock.mockReturnValueOnce(pending.promise)
    const first = restoreSession()
    const second = restoreSession()
    const third = restoreSession()
    expect(first).toBe(second)
    expect(second).toBe(third)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    pending.resolve(tokenResponse())
    await expect(Promise.all([first, second, third])).resolves.toEqual([true, true, true])
    expect(restoreSession()).toBe(first)
    await expect(restoreSession()).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    { name: 'отсутствие действующей сессии', status: 401 },
    { name: 'ошибка сервера', status: 503 },
    { name: 'ошибка сети', status: null },
  ])('при ошибке «$name» очищает старый токен и возвращает false', async ({ status }) => {
    client.setAccessToken('old-test-token')
    if (status === null) fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    else fetchMock.mockResolvedValueOnce(new Response('{"detail":"Ошибка refresh"}', { status }))
    const restoration = restoreSession()
    await expect(restoration).resolves.toBe(false)
    expect(client.hasAccessToken()).toBe(false)
    // Восстановление вызывается один раз при старте страницы, включая неудачный результат.
    expect(restoreSession()).toBe(restoration)
    await expect(restoreSession()).resolves.toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('при наличии Web Locks ждёт блокировку перед запросом refresh', async () => {
    const locked = deferred<AccessTokenResponse>()
    let refresh!: () => Promise<AccessTokenResponse>
    const acquire = vi.fn((_name: string, callback: () => Promise<AccessTokenResponse>) => {
      refresh = callback
      return locked.promise
    })
    vi.stubGlobal('navigator', { locks: { request: acquire } })
    const restoration = restoreSession()
    expect(restoreSession()).toBe(restoration)
    expect(acquire).toHaveBeenCalledExactlyOnceWith('ums-refresh-token', expect.any(Function))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(client.hasAccessToken()).toBe(false)
    // Эмулируется предоставление блокировки браузером, затем результат её callback.
    const result = await refresh()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/refresh')
    locked.resolve(result)
    await expect(restoration).resolves.toBe(true)
    expect(client.hasAccessToken()).toBe(true)
  })

  it('при отказе Web Locks очищает токен без незащищённого повторного refresh', async () => {
    client.setAccessToken('old-test-token')
    const acquire = vi.fn().mockRejectedValue(new Error('Блокировка недоступна'))
    vi.stubGlobal('navigator', { locks: { request: acquire } })
    await expect(restoreSession()).resolves.toBe(false)
    expect(client.hasAccessToken()).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(acquire).toHaveBeenCalledOnce()
  })
})
