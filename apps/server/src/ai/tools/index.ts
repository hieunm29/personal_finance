import type { BetaRunnableTool } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool'
import { buildMemoryTools } from './memoryTools'
import { buildReportTools } from './reportTools'
import { buildTransactionTools } from './transactionTools'
import { WRITE_TOOL_NAMES } from '../toolNames'

/** Một lần tool THỰC SỰ chạy trong lượt hiện tại (do code ghi lại, không phải lời model nói). */
export interface ToolCallRecord {
  name: string
  ok: boolean
  /** Với create_transaction: id giao dịch đã tạo; với remember_fact: id điều đã nhớ. */
  refId?: string
  /** Với tool GHI chạy thành công: câu mô tả việc đã làm, dùng khi không có câu trả lời của model. */
  summary?: string
  /** Số dư sau khi ghi của các tài khoản liên quan (VND). `spent`: tài khoản vừa bị chi. */
  balances?: { account: string; balanceVnd: number; spent: boolean }[]
}

/**
 * Ngữ cảnh mà server (không phải model) cung cấp cho tool.
 * authUserId được xác định qua bảng zalo_links → đây là ranh giới bảo mật.
 */
export interface ToolContext {
  authUserId: string
  /** Nếu có, mỗi lần tool chạy xong (thành công hoặc lỗi) sẽ được ghi vào đây. */
  callLog?: ToolCallRecord[]
  /**
   * Chỉ giữ tool ĐỌC. Dùng cho lượt chỉ-đề-xuất (tin có ảnh): bỏ hẳn tool ghi khỏi request nên
   * model không thể ghi trước khi người dùng xác nhận, chứ không chỉ dựa vào lời dặn trong prompt.
   */
  readOnly?: boolean
}

function extractRefId(result: unknown): string | undefined {
  if (typeof result !== 'string') return undefined
  try {
    const parsed = JSON.parse(result) as { transactionId?: unknown; factId?: unknown }
    const id = parsed.transactionId ?? parsed.factId
    return typeof id === 'string' ? id : undefined
  } catch {
    return undefined
  }
}

function extractSummary(name: string, result: unknown): string | undefined {
  if (typeof result !== 'string') return undefined
  try {
    const data = JSON.parse(result) as {
      type?: string; amountVnd?: number; category?: string; from?: string; to?: string
      undone?: string; remembered?: string; forgotten?: string
    }
    const money = () => `${data.amountVnd?.toLocaleString('vi-VN')}đ`
    switch (name) {
      case 'create_transaction':
        return `Đã ghi: ${data.type === 'income' ? 'Thu' : 'Chi'} ${money()} - ${data.category}`
      case 'create_transfer':
        return `Đã chuyển ${money()}: ${data.from} → ${data.to}`
      case 'undo_last_action':
        return data.undone ? `Đã hoàn tác: ${data.undone}` : undefined
      case 'remember_fact':
        return `Đã ghi nhớ: ${data.remembered}`
      case 'forget_fact':
        return `Đã quên: ${data.forgotten}`
      default:
        return undefined
    }
  } catch {
    return undefined
  }
}

function extractBalances(name: string, result: unknown): ToolCallRecord['balances'] {
  if (typeof result !== 'string') return undefined
  try {
    const data = JSON.parse(result) as {
      type?: string; account?: string; accountBalanceVnd?: number
      from?: string; fromBalanceVnd?: number; to?: string; toBalanceVnd?: number
    }
    const entries =
      name === 'create_transaction'
        ? [{ account: data.account, balanceVnd: data.accountBalanceVnd, spent: data.type === 'expense' }]
        : name === 'create_transfer'
          ? [
              { account: data.from, balanceVnd: data.fromBalanceVnd, spent: false },
              { account: data.to, balanceVnd: data.toBalanceVnd, spent: false },
            ]
          : []
    return entries.flatMap(({ account, balanceVnd, spent }) =>
      account !== undefined && balanceVnd !== undefined ? [{ account, balanceVnd, spent }] : [],
    )
  } catch {
    return undefined
  }
}

/**
 * Bọc tool để ghi nhật ký mỗi lần chạy. Nhờ vậy agent biết chắc tool nào đã chạy thật,
 * thay vì tin vào câu chữ của model ("Đã ghi…").
 */
function withCallLog<T extends BetaRunnableTool<any>>(tool: T, log: ToolCallRecord[] | undefined): T {
  if (!log) return tool
  return {
    ...tool,
    run: async (input: unknown, context?: unknown) => {
      try {
        const result = await tool.run(input as never, context as never)
        log.push({
          name: tool.name,
          ok: true,
          refId: extractRefId(result),
          summary: extractSummary(tool.name, result),
          balances: extractBalances(tool.name, result),
        })
        return result
      } catch (error) {
        log.push({ name: tool.name, ok: false })
        throw error
      }
    },
  }
}

/**
 * Tạo bộ tool cho một người dùng.
 *
 * Tool được tạo lại mỗi request để "đóng gói" authUserId, nhưng phần định nghĩa
 * (name/description/schema) gửi lên API luôn giống hệt nhau → prompt cache vẫn trúng.
 * Thứ tự tool phải cố định, vì đổi thứ tự cũng làm hỏng cache.
 */
export function buildTools(ctx: ToolContext) {
  const tools = [...buildTransactionTools(ctx), ...buildReportTools(ctx), ...buildMemoryTools(ctx)].map((tool) => withCallLog(tool, ctx.callLog))
  return ctx.readOnly ? tools.filter((tool) => !WRITE_TOOL_NAMES.has(tool.name)) : tools
}
