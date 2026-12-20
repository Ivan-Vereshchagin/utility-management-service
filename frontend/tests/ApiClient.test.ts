import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, apiRequest, getHealth, hasAccessToken, setAccessToken } from '../src/api/client'

const fetchMock = vi.fn<typeof fetch>()

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  setAccessToken(null)
  fetchMock.mockReset().mockImplementation(async () => jsonResponse({ status: 'ok' }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => setAccessToken(null))

describe('Формирование запроса API', () => {
  it('передаёт JSON, access-токен, дополнительные заголовки и сигнал отмены', async () => {
    setAccessToken('test-access-token')
    const controller = new AbortController()
    const data = { total_amount: '123.45', notes: 'Тестовое начисление' }
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 11 }))
    await expect(apiRequest('/properties/7/accruals', {
      method: 'PUT', json: data, headers: { 'X-Request-ID': 'test-request' }, signal: controller.signal,
    })).resolves.toEqual({ id: 11 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/properties/7/accruals')
    expect(options).toMatchObject({
      method: 'PUT', credentials: 'same-origin', body: JSON.stringify(data), signal: controller.signal,
    })
    const headers = new Headers(options!.headers)
    expect(headers.get('Accept')).toBe('application/json')
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('Authorization')).toBe('Bearer test-access-token')
    expect(headers.get('X-Request-ID')).toBe('test-request')
    expect(hasAccessToken()).toBe(true)
  })

  it('сохраняет явно заданные заголовки вместо значений по умолчанию', async () => {
    setAccessToken('memory-token')
    await apiRequest('/test', {
      method: 'POST', json: { test: true },
      headers: {
        accept: 'application/vnd.test+json', 'content-type': 'application/vnd.test+json',
        authorization: 'Bearer request-token',
      },
    })
    const headers = new Headers(fetchMock.mock.calls[0][1]!.headers)
    expect(headers.get('Accept')).toBe('application/vnd.test+json')
    expect(headers.get('Content-Type')).toBe('application/vnd.test+json')
    expect(headers.get('Authorization')).toBe('Bearer request-token')
  })

  it('передаёт FormData с файлом без JSON и без ручного Content-Type', async () => {
    const file = new File(['%PDF-тест'], 'квитанция.pdf', { type: 'application/pdf' })
    const formData = new FormData()
    formData.append('file', file)
    await apiRequest('/receipts/inspect-pdf', { method: 'POST', formData })
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/receipts/inspect-pdf')
    expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin' })
    expect(options!.body).toBe(formData)
    expect((options!.body as FormData).get('file')).toBe(file)
    // Границу multipart должен сформировать браузер вместе с телом запроса.
    expect(new Headers(options!.headers).has('Content-Type')).toBe(false)
  })

  it('после очистки токена выполняет getHealth без Authorization и тела', async () => {
    setAccessToken('old-token')
    setAccessToken(null)
    expect(hasAccessToken()).toBe(false)
    await expect(getHealth()).resolves.toEqual({ status: 'ok' })
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/health')
    expect(options!.body).toBeUndefined()
    expect(options!.method).toBeUndefined()
    expect(options!.credentials).toBe('same-origin')
    const headers = new Headers(options!.headers)
    expect(headers.has('Authorization')).toBe(false)
    expect(headers.has('Content-Type')).toBe(false)
    expect(headers.get('Accept')).toBe('application/json')
  })

  it('возвращает undefined для 204 и не пытается прочитать JSON', async () => {
    const response = new Response(null, { status: 204 })
    const readJson = vi.spyOn(response, 'json')
    fetchMock.mockResolvedValueOnce(response)
    await expect(apiRequest('/properties/7/accruals/11', { method: 'DELETE' })).resolves.toBeUndefined()
    expect(readJson).not.toHaveBeenCalled()
  })
})

describe('Ошибки API', () => {
  it('сохраняет статус и текст detail в ApiError', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: 'Недостаточно прав' }, 403))
    const failure = apiRequest('/test')
    await expect(failure).rejects.toBeInstanceOf(ApiError)
    await expect(failure).rejects.toMatchObject({
      name: 'ApiError', status: 403, detail: 'Недостаточно прав', message: 'Недостаточно прав',
    })
  })

  it.each([
    { body: { detail: [{ loc: ['body', 'email'], msg: 'Некорректный email' }] }, detail: [{ loc: ['body', 'email'], msg: 'Некорректный email' }] },
    { body: { message: 'Нет поля detail' }, detail: null },
    { body: null, detail: null },
    { body: 'Ошибка сервера', detail: null },
  ])('обрабатывает нестандартное тело ошибки $body', async ({ body, detail }) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(body, 422))
    await expect(apiRequest('/test')).rejects.toMatchObject({
      name: 'ApiError', status: 422, detail, message: 'Ошибка запроса (422)',
    })
  })

  it('обрабатывает HTML вместо JSON в ошибке прокси', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', {
      status: 502, headers: { 'Content-Type': 'text/html' },
    }))
    await expect(apiRequest('/test')).rejects.toMatchObject({
      name: 'ApiError', status: 502, detail: null, message: 'Ошибка запроса (502)',
    })
  })

  it.each([
    new TypeError('Failed to fetch'), new DOMException('Запрос отменён', 'AbortError'),
  ])('передаёт исходную сетевую ошибку или отмену вызывающему коду: %s', async (error) => {
    fetchMock.mockRejectedValueOnce(error)
    await expect(apiRequest('/test')).rejects.toBe(error)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
