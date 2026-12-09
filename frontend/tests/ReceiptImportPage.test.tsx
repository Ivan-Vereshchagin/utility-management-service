import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, apiRequest, hasAccessToken, setAccessToken } from '../src/api/client'
import type { PropertySummary } from '../src/api/properties'
import type { PdfInspection } from '../src/api/receipts'
import ReceiptImportPage from '../src/pages/ReceiptImportPage'

vi.mock('../src/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/client')>()
  return { ...actual, apiRequest: vi.fn() }
})

const request = vi.mocked(apiRequest)
const inspect = vi.fn<() => Promise<PdfInspection>>()
const save = vi.fn<() => Promise<unknown>>()
const createUrl = vi.fn<() => string>()
const revokeUrl = vi.fn()
const property: PropertySummary = {
  id: 7, owner_id: 1, name: 'Тестовый объект', address: 'Тестовая улица, д. 7',
  created_at: '2026-10-01T00:00:00Z', role: 'owner',
}
const services = [
  { code: 'hot_water', name: 'Горячая вода' },
  { code: 'cold_water', name: 'Холодная вода' },
]
const confirmLabel = 'Подтверждаю, что квитанция относится к этому объекту'
const submitLabel = 'Подтвердить и создать начисление'

function inspection(): PdfInspection {
  return {
    filename: 'квитанция.pdf', page_count: 1,
    pages: [{ number: 1, text: 'Служебный текст OCR, не показывать пользователю', source: 'ocr', rotation: 0 }],
    status: 'ocr_used', truncated: false, timings_ms: { total: 100 },
    parsed: {
      address: 'Тестовая улица, д. 7, кв. 2',
      period_start: '2026-10-01', period_end: '2026-10-31', total_amount: '100.00',
      lines: [
        { service_type_code: 'hot_water', description: 'ХВС на ГВС', amount: '20.00' },
        { service_type_code: 'hot_water', description: 'ТЭ на ГВС', amount: '30.00' },
      ],
      category_totals: { hot_water: '50.00' }, unallocated_amount: '50.00',
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

beforeEach(() => {
  setAccessToken('тестовый-access-токен')
  inspect.mockReset().mockResolvedValue(inspection())
  save.mockReset().mockResolvedValue({})
  createUrl.mockReset().mockReturnValue('blob:receipt-1')
  revokeUrl.mockReset()
  // jsdom не создаёт адреса Blob: подменяется только браузерное хранилище файлов.
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createUrl
    static revokeObjectURL = revokeUrl
  })
  request.mockReset().mockImplementation(async (path, options) => {
    if (path === '/properties/7' && !options?.method) return property
    if (path === '/service-types' && !options?.method) return services
    if (path === '/receipts/inspect-pdf' && options?.method === 'POST') return inspect()
    if (path === '/properties/7/accruals' && options?.method === 'POST') return save()
    throw new Error(`Непредусмотренный запрос: ${options?.method ?? 'GET'} ${path}`)
  })
})

afterEach(() => {
  setAccessToken(null)
  vi.useRealTimers()
})

function renderPage(path = '/properties/7/receipts') {
  const user = userEvent.setup()
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/properties/:propertyId/receipts" element={<ReceiptImportPage />} />
        <Route path="/properties/:propertyId" element={<h1>Страница объекта после сохранения</h1>} />
      </Routes>
    </MemoryRouter>,
  )
  return { ...view, user }
}

type User = ReturnType<typeof userEvent.setup>

async function chooseFile(user: User, file = new File(['%PDF-тест'], 'квитанция.pdf', { type: 'application/pdf' })) {
  const input = await screen.findByLabelText('Файл квитанции')
  await user.upload(input, file)
  // jsdom проверяет внутренний FileList и не видит файл, выбранный через user-event.
  // Отключаем только нативную проверку этой формы; проверки приложения остаются реальными.
  input.closest('form')!.noValidate = true
  return { input, file }
}

async function reviewReceipt() {
  const view = renderPage()
  await chooseFile(view.user)
  await view.user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
  await screen.findByRole('button', { name: 'Добавить услугу' })
  return view
}

function uploadOptions() {
  return request.mock.calls.find(([path]) => path === '/receipts/inspect-pdf')?.[1]
}

describe('Доступ и выбор PDF', () => {
  it('без входа предлагает авторизацию и не запрашивает объект', () => {
    setAccessToken(null)
    renderPage()
    expect(screen.getByRole('link', { name: 'Войти' })).toHaveAttribute('href', '/login')
    expect(screen.queryByLabelText('Файл квитанции')).not.toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()
  })

  it('читателю недоступны загрузка и создание начисления', async () => {
    request.mockResolvedValueOnce({ ...property, role: 'reader' })
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Загрузка квитанций доступна владельцу и редактору')
    expect(screen.queryByLabelText('Файл квитанции')).not.toBeInTheDocument()
    expect(inspect).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['owner', 'editor'] as const)('разрешает загрузку для роли %s и ждёт выбора файла', async (role) => {
    request.mockResolvedValueOnce({ ...property, role })
    renderPage()
    expect(await screen.findByLabelText('Файл квитанции')).toHaveAttribute('accept', 'application/pdf,.pdf')
    expect(screen.getByRole('button', { name: 'Распознать квитанцию' })).toBeDisabled()
    expect(screen.getByRole('link', { name: 'К объекту' })).toHaveAttribute('href', '/properties/7')
  })

  it('передаёт выбранный PDF в multipart с возможностью отмены, без создания начисления', async () => {
    const pending = deferred<PdfInspection>()
    inspect.mockReturnValueOnce(pending.promise)
    const { user } = renderPage()
    const { file } = await chooseFile(user, new File(['%PDF'], 'КВИТАНЦИЯ.PDF', { type: 'application/pdf' }))
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    const options = uploadOptions()!
    expect(options.method).toBe('POST')
    expect(options.formData).toBeInstanceOf(FormData)
    expect(options.formData!.get('file')).toBe(file)
    expect(options.json).toBeUndefined()
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(options.signal!.aborted).toBe(false)
    expect(save).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(inspection()) })
    expect(await screen.findByRole('heading', { name: 'Проверьте результат' })).toBeInTheDocument()
  })

  it('отклоняет расширение не PDF даже при обходе фильтра выбора файла', async () => {
    const { user } = renderPage()
    const input = await screen.findByLabelText('Файл квитанции')
    const unfilteredUser = userEvent.setup({ applyAccept: false })
    await unfilteredUser.upload(input, new File(['текст'], 'квитанция.txt'))
    fireEvent.submit(input.closest('form')!)
    expect(screen.getByRole('alert')).toHaveTextContent('Выберите PDF-файл')
    expect(inspect).not.toHaveBeenCalled()
    await chooseFile(user)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([0, 10 * 1024 * 1024 + 1])('отклоняет размер %i байт до отправки', async (size) => {
    const { user } = renderPage()
    await chooseFile(user, new File([new Uint8Array(size)], 'квитанция.pdf', { type: 'application/pdf' }))
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Выберите непустой PDF размером до 10 МБ')
    expect(inspect).not.toHaveBeenCalled()
  })

  it('разрешает PDF ровно 10 МБ', async () => {
    const { user } = renderPage()
    await chooseFile(user, new File([new Uint8Array(10 * 1024 * 1024)], 'квитанция.pdf', { type: 'application/pdf' }))
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    await screen.findByRole('heading', { name: 'Проверьте результат' })
    expect(inspect).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
  })
})

describe('Ожидание, ошибки и отмена распознавания', () => {
  it('блокирует повторную отправку и смену файла до ответа', async () => {
    const pending = deferred<PdfInspection>()
    inspect.mockReturnValueOnce(pending.promise)
    const { user } = renderPage()
    const { input } = await chooseFile(user)
    await user.dblClick(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    expect(inspect).toHaveBeenCalledOnce()
    expect(input).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Распознаём…' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Прошло 0 с.')
    await act(async () => { pending.resolve(inspection()) })
    await screen.findByRole('heading', { name: 'Проверьте результат' })
    expect(screen.queryByText(/Распознаём квитанцию…/)).not.toBeInTheDocument()
  })

  it('обновляет время ожидания и останавливает таймер после ответа', async () => {
    const pending = deferred<PdfInspection>()
    inspect.mockReturnValueOnce(pending.promise)
    const { user } = renderPage()
    const { input } = await chooseFile(user)
    vi.useFakeTimers()
    const startTimer = vi.spyOn(window, 'setInterval')
    const stopTimer = vi.spyOn(window, 'clearInterval')
    fireEvent.submit(input.closest('form')!)
    expect(screen.getByRole('status')).toHaveTextContent('Прошло 0 с.')
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(screen.getByRole('status')).toHaveTextContent('Прошло 5 с.')
    await act(async () => { pending.resolve(inspection()) })
    expect(screen.getByRole('heading', { name: 'Проверьте результат' })).toBeInTheDocument()
    expect(stopTimer).toHaveBeenCalledWith(startTimer.mock.results[0].value)
  })

  it.each([
    [new ApiError(422, 'Повреждённый PDF'), 'Повреждённый PDF'],
    [new ApiError(503, 'Модель OCR недоступна'), 'Модель OCR недоступна'],
    [new Error('connection lost'), 'Не удалось связаться с сервером. Повторите распознавание.'],
  ])('показывает ошибку распознавания и повторяет запрос с тем же файлом', async (error, message) => {
    inspect.mockRejectedValueOnce(error)
    const { user } = renderPage()
    const { input, file } = await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(input).toBeEnabled()
    expect((input as HTMLInputElement).files?.[0]).toBe(file)
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    await screen.findByRole('heading', { name: 'Проверьте результат' })
    expect(inspect).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
  })

  it('при 401 удаляет токен и предлагает войти заново', async () => {
    inspect.mockRejectedValueOnce(new ApiError(401, 'Требуется вход'))
    const { user } = renderPage()
    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    expect(await screen.findByRole('link', { name: 'Войти' })).toBeInTheDocument()
    expect(hasAccessToken()).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['resolve', 'reject'] as const)('отмена прерывает запрос и игнорирует запоздалый %s', async (outcome) => {
    const pending = deferred<PdfInspection>()
    inspect.mockReturnValueOnce(pending.promise)
    const { user } = renderPage()
    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    const signal = uploadOptions()!.signal!
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(signal.aborted).toBe(true)
    expect(screen.getByRole('button', { name: 'Распознать квитанцию' })).toBeDisabled()
    expect(revokeUrl).toHaveBeenCalledWith('blob:receipt-1')
    await act(async () => {
      if (outcome === 'resolve') pending.resolve(inspection())
      else pending.reject(new Error('Запрос отменён'))
    })
    expect(screen.queryByRole('heading', { name: 'Проверьте результат' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
  })

  it('ответ отменённого запроса не заменяет результат нового распознавания', async () => {
    const old = deferred<PdfInspection>()
    const current = deferred<PdfInspection>()
    inspect.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const { user } = renderPage()
    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    await chooseFile(user, new File(['%PDF новый'], 'новая.pdf', { type: 'application/pdf' }))
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    await act(async () => { old.resolve(inspection()) })
    expect(screen.getByRole('button', { name: 'Распознаём…' })).toBeDisabled()
    expect(screen.queryByRole('heading', { name: 'Проверьте результат' })).not.toBeInTheDocument()
    await act(async () => { current.resolve({ ...inspection(), filename: 'новая.pdf' }) })
    expect(await screen.findByText('новая.pdf · Страниц: 1')).toBeInTheDocument()
  })

  it('после отмены очищает поле файла и позволяет заново выбрать тот же PDF', async () => {
    const pending = deferred<PdfInspection>()
    inspect.mockReturnValueOnce(pending.promise)
    const { user } = renderPage()
    const { input, file } = await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect((input as HTMLInputElement).files).toHaveLength(0)
    await chooseFile(user, file)
    expect(screen.getByRole('button', { name: 'Распознать квитанцию' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    await screen.findByRole('heading', { name: 'Проверьте результат' })
    expect(inspect).toHaveBeenCalledTimes(2)
    await act(async () => { pending.resolve(inspection()) })
  })

  it('при уходе со страницы прерывает запрос и освобождает адрес PDF', async () => {
    const pending = deferred<PdfInspection>()
    inspect.mockReturnValueOnce(pending.promise)
    const { user, unmount } = renderPage()
    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    const signal = uploadOptions()!.signal!
    unmount()
    expect(signal.aborted).toBe(true)
    expect(revokeUrl).toHaveBeenCalledWith('blob:receipt-1')
    await act(async () => { pending.reject(new Error('Запрос отменён')) })
    expect(save).not.toHaveBeenCalled()
  })
})

describe('Проверка черновика и подтверждение', () => {
  it('заполняет поля, показывает оба адреса, сводку услуг и PDF без сырого OCR-текста', async () => {
    const { user } = await reviewReceipt()
    expect(screen.getByText(property.address)).toBeInTheDocument()
    expect(screen.getByText('Тестовая улица, д. 7, кв. 2')).toBeInTheDocument()
    expect(screen.getByLabelText('Начало периода')).toHaveValue('2026-10-01')
    expect(screen.getByLabelText('Конец периода')).toHaveValue('2026-10-31')
    expect(screen.getByLabelText('Месяц учёта')).toHaveValue('2026-10')
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('100.00')
    expect(screen.getAllByLabelText('Название строки в квитанции').map((input) => (input as HTMLInputElement).value))
      .toEqual(['ХВС на ГВС', 'ТЭ на ГВС'])
    expect(screen.getByText('Горячая вода', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/50,00\s*₽/)
    expect(screen.getByText(/^Без разбивки/)).toHaveTextContent(/50,00\s*₽/)
    expect(screen.queryByText(inspection().pages[0].text)).not.toBeInTheDocument()
    await user.click(screen.getByText('Посмотреть PDF'))
    expect(screen.getByTitle('Загруженная квитанция')).toHaveAttribute('src', 'blob:receipt-1')
    expect(screen.getByRole('link', { name: 'Открыть в отдельной вкладке' }))
      .toHaveAttribute('href', 'blob:receipt-1')
    expect(save).not.toHaveBeenCalled()
  })

  it('требует явного подтверждения адреса и снова блокирует сохранение при снятии отметки', async () => {
    const { user } = await reviewReceipt()
    const submit = screen.getByRole('button', { name: submitLabel })
    expect(submit).toBeDisabled()
    await user.click(submit)
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByLabelText(confirmLabel))
    expect(submit).toBeEnabled()
    await user.click(screen.getByLabelText(confirmLabel))
    expect(submit).toBeDisabled()
    expect(save).not.toHaveBeenCalled()
  })

  it('сохраняет исправленные данные для выбранного объекта и переходит к нему', async () => {
    const { user } = await reviewReceipt()
    await user.clear(screen.getByLabelText('Начислено, ₽'))
    await user.type(screen.getByLabelText('Начислено, ₽'), '120,50')
    await user.clear(screen.getAllByLabelText('Сумма, ₽')[0])
    await user.type(screen.getAllByLabelText('Сумма, ₽')[0], '25,50')
    await user.selectOptions(screen.getAllByLabelText('Вид услуги')[0], 'cold_water')
    fireEvent.change(screen.getByLabelText('Месяц учёта'), { target: { value: '2026-11' } })
    await user.click(screen.getByLabelText(confirmLabel))
    await user.click(screen.getByRole('button', { name: submitLabel }))
    expect(await screen.findByRole('heading', { name: 'Страница объекта после сохранения' })).toBeInTheDocument()
    expect(save).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledWith('/properties/7/accruals', {
      method: 'POST', json: {
        period_start: '2026-10-01', period_end: '2026-10-31',
        accounting_month: '2026-11-01', total_amount: '120.50',
        lines: [
          { service_type_code: 'cold_water', description: 'ХВС на ГВС', amount: '25.50' },
          { service_type_code: 'hot_water', description: 'ТЭ на ГВС', amount: '30.00' },
        ],
      },
    })
    expect(revokeUrl).toHaveBeenCalledWith('blob:receipt-1')
  })

  it('позволяет вручную заполнить пустой результат и предупреждает о неполном разборе', async () => {
    const empty = inspection()
    empty.filename = null
    empty.status = 'needs_ocr'
    empty.truncated = true
    empty.parsed = {
      address: null, period_start: null, period_end: null, total_amount: null,
      lines: [], category_totals: {}, unallocated_amount: null,
    }
    inspect.mockResolvedValueOnce(empty)
    const { user } = await reviewReceipt()
    expect(screen.getByText('квитанция.pdf · Страниц: 1')).toBeInTheDocument()
    expect(screen.getByText('Не удалось определить')).toBeInTheDocument()
    expect(screen.getByText(/Текст не удалось распознать/)).toBeInTheDocument()
    expect(screen.getByText(/Обработана только часть текста/)).toBeInTheDocument()
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('')
    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '2026-10-01' } })
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-10-31' } })
    await user.type(screen.getByLabelText('Начислено, ₽'), '100')
    await user.click(screen.getByLabelText(confirmLabel))
    await user.click(screen.getByRole('button', { name: submitLabel }))
    await screen.findByRole('heading', { name: 'Страница объекта после сохранения' })
    expect(request).toHaveBeenCalledWith('/properties/7/accruals', {
      method: 'POST', json: {
        period_start: '2026-10-01', period_end: '2026-10-31',
        accounting_month: undefined, total_amount: '100', lines: [],
      },
    })
  })

  it('отмена черновика сбрасывает файл, значения и подтверждение перед новым распознаванием', async () => {
    const { user } = await reviewReceipt()
    await user.click(screen.getByLabelText(confirmLabel))
    await user.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.getByRole('button', { name: 'Распознать квитанцию' })).toBeDisabled()
    expect((screen.getByLabelText('Файл квитанции') as HTMLInputElement).files).toHaveLength(0)
    expect(revokeUrl).toHaveBeenCalledWith('blob:receipt-1')
    await chooseFile(user)
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    await screen.findByRole('button', { name: 'Добавить услугу' })
    expect(screen.getByLabelText(confirmLabel)).not.toBeChecked()
    expect(screen.getByRole('button', { name: submitLabel })).toBeDisabled()
    expect(save).not.toHaveBeenCalled()
  })

  it('ошибка сохранения оставляет исправленный черновик и позволяет повторить подтверждение', async () => {
    save.mockRejectedValueOnce(new ApiError(403, 'Недостаточно прав'))
    const { user } = await reviewReceipt()
    await user.clear(screen.getByLabelText('Начислено, ₽'))
    await user.type(screen.getByLabelText('Начислено, ₽'), '110')
    await user.click(screen.getByLabelText(confirmLabel))
    await user.click(screen.getByRole('button', { name: submitLabel }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Недостаточно прав')
    expect(screen.getByLabelText('Начислено, ₽')).toHaveValue('110')
    expect(screen.getByLabelText(confirmLabel)).toBeChecked()
    await user.click(screen.getByRole('button', { name: submitLabel }))
    await screen.findByRole('heading', { name: 'Страница объекта после сохранения' })
    expect(save).toHaveBeenCalledTimes(2)
    expect(inspect).toHaveBeenCalledOnce()
  })

  it.each([401, 404])('ошибка %i при подтверждении передаётся оболочке страницы', async (status) => {
    save.mockRejectedValueOnce(new ApiError(status, 'Ошибка доступа'))
    const { user } = await reviewReceipt()
    await user.click(screen.getByLabelText(confirmLabel))
    await user.click(screen.getByRole('button', { name: submitLabel }))
    if (status === 401) {
      await screen.findByRole('link', { name: 'Войти' })
      expect(hasAccessToken()).toBe(false)
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден')
    }
    expect(screen.queryByRole('heading', { name: 'Страница объекта после сохранения' })).not.toBeInTheDocument()
  })

  it('освобождает предыдущий адрес предпросмотра при замене файла', async () => {
    createUrl.mockReturnValueOnce('blob:old').mockReturnValueOnce('blob:new')
    const { user, unmount } = renderPage()
    await chooseFile(user)
    await chooseFile(user, new File(['%PDF новый'], 'новая.pdf', { type: 'application/pdf' }))
    expect(revokeUrl).toHaveBeenCalledWith('blob:old')
    expect(revokeUrl).not.toHaveBeenCalledWith('blob:new')
    await user.click(screen.getByRole('button', { name: 'Распознать квитанцию' }))
    await screen.findByRole('heading', { name: 'Проверьте результат' })
    expect(screen.getByTitle('Загруженная квитанция')).toHaveAttribute('src', 'blob:new')
    unmount()
    expect(revokeUrl).toHaveBeenCalledWith('blob:new')
  })
})
