import { Hono } from 'hono'
import { timingSafeEqual } from 'node:crypto'
import { db } from '../../db'
import { zaloProcessedMessages } from '../../db/schema'
import { runAgent as defaultRunAgent } from '../../ai/agent'
import { clearHistory } from '../../ai/memory'
import { getProfileIdByAuthUser } from '../../ai/userContext'
import { consumeLinkCode, findAuthUserByZaloId, unlinkByZaloId } from './linking'
import {
  downloadImage as defaultDownloadImage,
  sendMessage as defaultSendMessage,
  sendTyping as defaultSendTyping,
  type DownloadedImage,
} from './zaloClient'

/** Payload Zalo gửi tới webhook (chỉ các trường ta dùng). */
interface ZaloUpdate {
  event_name?: string
  message?: {
    message_id?: string
    text?: string
    /** `message.image.received`: link ảnh (tài liệu chính thức) và chú thích người dùng gõ kèm. */
    photo_url?: string
    /** Bản mirror của tài liệu ghi tên trường là `photo`; nhận cả hai cho chắc. */
    photo?: string
    caption?: string
    from?: { id?: string; display_name?: string; is_bot?: boolean }
    chat?: { id?: string; chat_type?: string }
  }
}

export interface ZaloWebhookDeps {
  runAgent: (input: { authUserId: string; text: string; channel?: string; image?: DownloadedImage }) => Promise<string>
  downloadImage: (url: string) => Promise<DownloadedImage>
  sendMessage: (chatId: string, text: string) => Promise<void>
  sendTyping: (chatId: string) => Promise<void>
  secret: () => string | undefined
}

const HELP_TEXT = [
  'Chào bạn! Mình là trợ lý tài chính 💰',
  'Bạn có thể nhắn như:',
  '• "mua cà phê 45k"',
  '• "nhận lương 20 triệu"',
  '• "tháng này tiêu bao nhiêu?"',
  '• "tổng tài sản của tôi"',
  '• gửi ảnh hóa đơn / ảnh chuyển khoản: mình đọc rồi hỏi bạn xác nhận trước khi ghi',
  '• "hoàn tác" để xóa giao dịch vừa ghi',
  '',
  'Lệnh: /reset xóa trí nhớ hội thoại, /unlink hủy liên kết.',
].join('\n')

const NOT_LINKED_TEXT = [
  'Tài khoản Zalo này chưa liên kết với ứng dụng.',
  'Vào web → Cài đặt → Liên kết Zalo để lấy mã, rồi gửi: /link MÃ_CỦA_BẠN',
].join('\n')

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

const STORAGE_ERROR_TEXT = 'Hệ thống đang gặp lỗi nên mình chưa xử lý được tin vừa rồi. Bạn gửi lại sau ít phút giúp mình nhé.'

/** Trả true nếu message_id này CHƯA từng xử lý (và đánh dấu đã xử lý). Lỗi DB được ném ra. */
function markProcessed(messageId: string): boolean {
  // Trùng khóa chính (Zalo gửi lại webhook cũ) thì không chèn gì và không trả về dòng nào.
  return db.insert(zaloProcessedMessages).values({ messageId }).onConflictDoNothing().returning().get() !== undefined
}

export function createZaloWebhook(overrides: Partial<ZaloWebhookDeps> = {}) {
  const deps: ZaloWebhookDeps = {
    runAgent: defaultRunAgent,
    downloadImage: defaultDownloadImage,
    sendMessage: defaultSendMessage,
    sendTyping: defaultSendTyping,
    secret: () => process.env.ZALO_WEBHOOK_SECRET,
    ...overrides,
  }

  // Hàng đợi tuần tự theo từng người gửi: tin sau chờ tin trước xử lý xong.
  const queues = new Map<string, Promise<void>>()
  const enqueue = (key: string, job: () => Promise<void>) => {
    const next = (queues.get(key) ?? Promise.resolve()).then(job).catch((error) => {
      console.error('[zalo] xử lý tin nhắn lỗi', error)
    })
    queues.set(key, next)
    void next.finally(() => {
      if (queues.get(key) === next) queues.delete(key)
    })
  }

  /**
   * Xếp hàng một tin: tạo câu trả lời rồi gửi. Lỗi khi tạo thì chưa ghi gì nên mời gửi lại.
   * Lỗi khi gửi chỉ ghi log (ở enqueue): có thể đã ghi giao dịch, gửi lại sẽ bị trùng.
   */
  const respond = (zaloUserId: string, chatId: string, answer: () => string | Promise<string>) =>
    enqueue(zaloUserId, async () => {
      let reply: string
      try {
        reply = await answer()
      } catch (error) {
        console.error('[zalo] xử lý tin nhắn lỗi', error)
        reply = STORAGE_ERROR_TEXT
      }
      await deps.sendMessage(chatId, reply)
    })

  async function handleText(zaloUserId: string, chatId: string, displayName: string | undefined, rawText: string): Promise<string> {
    const text = rawText.trim()
    const [command, ...args] = text.split(/\s+/)
    const lowerCommand = command.toLowerCase()

    if (lowerCommand === '/link') {
      const result = consumeLinkCode(args[0] ?? '', zaloUserId, displayName)
      return result.ok
        ? 'Liên kết thành công! 🎉\n\n' + HELP_TEXT
        : result.reason === 'invalid_code'
          ? 'Mã không đúng hoặc đã hết hạn (10 phút). Hãy lấy mã mới trên web.'
          : 'Tài khoản Zalo này đang liên kết với người dùng khác. Gửi /unlink trước nếu muốn đổi.'
    }

    const authUserId = findAuthUserByZaloId(zaloUserId)
    if (!authUserId) return NOT_LINKED_TEXT

    if (lowerCommand === '/start' || lowerCommand === '/help') return HELP_TEXT
    if (lowerCommand === '/unlink') {
      unlinkByZaloId(zaloUserId)
      return 'Đã hủy liên kết. Dữ liệu trên web vẫn được giữ nguyên.'
    }
    if (lowerCommand === '/reset') {
      clearHistory(getProfileIdByAuthUser(authUserId))
      return 'Đã xóa trí nhớ hội thoại.'
    }

    await deps.sendTyping(chatId)
    return deps.runAgent({ authUserId, text, channel: 'zalo' })
  }

  /** Ảnh hóa đơn / chuyển khoản: bot đọc rồi ĐỀ XUẤT; chỉ ghi khi người dùng trả lời xác nhận (xem agent.ts). */
  async function handleImage(zaloUserId: string, chatId: string, photoUrl: string, caption: string | undefined): Promise<string> {
    const authUserId = findAuthUserByZaloId(zaloUserId)
    if (!authUserId) return NOT_LINKED_TEXT // chưa liên kết thì không tải ảnh

    await deps.sendTyping(chatId)
    let image: DownloadedImage
    try {
      image = await deps.downloadImage(photoUrl)
    } catch (error) {
      console.error('[zalo] tải ảnh lỗi:', error instanceof Error ? error.message : error)
      return 'Mình không đọc được ảnh này (quá lớn, đã hết hạn hoặc không phải ảnh). Bạn gửi lại ảnh khác, hoặc nhắn số tiền giúp mình nhé.'
    }
    return deps.runAgent({ authUserId, text: caption?.trim() ?? '', channel: 'zalo', image })
  }

  const route = new Hono()

  route.post('/', async (c) => {
    // 1. Xác thực: chỉ Zalo (biết secret) mới gọi được webhook này.
    const expected = deps.secret()
    const received = c.req.header('x-bot-api-secret-token') ?? ''
    if (!expected || !safeEqual(received, expected)) return c.json({ ok: false }, 401)

    const update = (await c.req.json().catch(() => null)) as ZaloUpdate | null
    const message = update?.message
    const zaloUserId = message?.from?.id
    const chatId = message?.chat?.id ?? zaloUserId
    if (!message || !zaloUserId || !chatId || message.from?.is_bot) return c.json({ ok: true })

    // 2. Chống trùng: Zalo có thể gửi lại cùng 1 tin nếu lần trước phản hồi chậm.
    try {
      if (message.message_id && !markProcessed(message.message_id)) return c.json({ ok: true, duplicate: true })
    } catch (error) {
      // Không chống trùng được thì không xử lý. Vẫn trả 200 để chỉ người dùng gửi lại, tránh ghi hai lần.
      console.error('[zalo] lỗi chống trùng tin nhắn', error)
      respond(zaloUserId, chatId, () => STORAGE_ERROR_TEXT)
      return c.json({ ok: true })
    }

    // 3. Xử lý NỀN rồi trả 200 ngay — gọi AI mất vài giây, không để Zalo phải chờ.
    if (update?.event_name === 'message.text.received' && message.text) {
      respond(zaloUserId, chatId, () => handleText(zaloUserId, chatId, message.from?.display_name, message.text!))
    } else if (update?.event_name === 'message.image.received' && (message.photo_url ?? message.photo)) {
      const photoUrl = (message.photo_url ?? message.photo)!
      respond(zaloUserId, chatId, () => handleImage(zaloUserId, chatId, photoUrl, message.caption))
    } else {
      respond(zaloUserId, chatId, () => 'Hiện mình chỉ hiểu tin nhắn chữ và ảnh thôi 🙏')
    }
    return c.json({ ok: true })
  })

  /** Dùng trong test: chờ mọi tin nhắn đang xếp hàng xử lý xong. */
  const waitIdle = async () => {
    while (queues.size > 0) await Promise.all([...queues.values()])
  }

  return { route, waitIdle }
}
