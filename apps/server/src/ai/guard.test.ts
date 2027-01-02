import { describe, expect, test } from 'bun:test'
import { buildActionNote, checkReply, finalizeReply, stripActionNotes } from './guard'

const created = [{ name: 'create_transaction', ok: true, refId: 'tx-1' }]
const readOnly = [{ name: 'get_monthly_summary', ok: true }]

describe('hallucination guard', () => {
  test('claiming a write without create_transaction triggers a retry, then a hard block', () => {
    const reply = 'Đã ghi: thu 28.000.000đ – Lương – ví Tiền mặt.\nGõ *hoàn tác* nếu sai.'
    expect(checkReply(reply, []).action).toBe('retry')
    expect(checkReply(reply, readOnly).action).toBe('retry')
    expect(finalizeReply(reply, [])).toMatch(/CHƯA ghi được/)
  })

  test('a real write passes', () => {
    const reply = '✅ Đã ghi: chi 45.000đ – Cafe – ví Tiền mặt.'
    expect(checkReply(reply, created).action).toBe('accept')
    expect(finalizeReply(reply, created)).toBe(reply)
  })

  test('a failed write still counts as not written', () => {
    expect(checkReply('Mình đã ghi 45.000đ', [{ name: 'create_transaction', ok: false }]).action).toBe('retry')
  })

  test('undo claims need a successful undo_last_action', () => {
    expect(checkReply('Đã hoàn tác: Chi 45.000đ', []).action).toBe('retry')
    expect(checkReply('Đã hoàn tác: Chi 45.000đ', [{ name: 'undo_last_action', ok: true }]).action).toBe('accept')
  })

  test('statistics with amounts but no tool call trigger a retry', () => {
    expect(checkReply('Tháng 11: tổng thu 28.000.000đ', []).action).toBe('retry')
    expect(checkReply('Tháng 11: tổng thu 28.000.000đ', readOnly).action).toBe('accept')
    // Sau khi thử lại, câu thống kê không bị chặn cứng (chỉ chặn câu nói đã ghi/hoàn tác).
    expect(finalizeReply('Tháng 11: tổng thu 28.000.000đ', [])).toBe('Tháng 11: tổng thu 28.000.000đ')
  })

  test('plain chat and sentences about the user are not flagged', () => {
    expect(checkReply('Chào bạn! Mình giúp gì được?', []).action).toBe('accept')
    expect(checkReply('Bạn đã ghi 2 khoản chi tháng này.', readOnly).action).toBe('accept')
  })

  test('memory claims need the matching memory tool', () => {
    const remembered = [{ name: 'remember_fact', ok: true, refId: 'f-1' }]
    // "Đã ghi nhớ" không bị coi là ghi giao dịch.
    expect(checkReply('Đã ghi nhớ: cà phê ghi vào ví Momo.', remembered).action).toBe('accept')
    expect(checkReply('Đã ghi nhớ: cà phê ghi vào ví Momo.', []).action).toBe('retry')
    expect(finalizeReply('Đã ghi nhớ: cà phê ghi vào ví Momo.', [])).toMatch(/CHƯA ghi nhớ/)
    expect(checkReply('Mình đã quên điều đó rồi.', []).action).toBe('retry')
    expect(checkReply('Mình đã quên điều đó rồi.', [{ name: 'forget_fact', ok: true }]).action).toBe('accept')
    // Liệt kê điều đã nhớ từ trước không cần gọi tool.
    expect(checkReply('Mình đang nhớ: cà phê ghi vào ví Momo.', []).action).toBe('accept')
    // Ghi nhớ thành công không "bảo lãnh" cho câu ghi giao dịch.
    expect(checkReply('Đã ghi: chi 45.000đ – Cafe.', remembered).action).toBe('retry')
    // "Đã lưu" mơ hồ → chấp nhận cả remember_fact.
    expect(checkReply('Đã lưu lại sở thích của bạn.', remembered).action).toBe('accept')
  })

  test('transfer claims need a successful create_transfer', () => {
    expect(checkReply('⇄ Đã chuyển 2.000.000đ: VPB → Tiền mặt.', []).action).toBe('retry')
    expect(checkReply('Đã rút 2.000.000đ về tiền mặt.', created).action).toBe('retry')
    expect(finalizeReply('Đã rút 2.000.000đ về tiền mặt.', [])).toMatch(/CHƯA chuyển/)
    expect(checkReply('⇄ Đã chuyển 2.000.000đ: VPB → Tiền mặt.', [{ name: 'create_transfer', ok: true }]).action).toBe('accept')
    // Ghi một khoản chi có chữ "chuyển" trong nội dung không bị coi là chuyển khoản.
    expect(checkReply('Đã ghi: chi 5.000.000đ – chuyển cho mẹ.', created).action).toBe('accept')
  })

  describe('B17 money sent to someone else is an expense, not a transfer', () => {
    const expense = (amount: string) => ({ name: 'create_transaction', ok: true, summary: `Đã ghi: Chi ${amount}đ - Quà tặng` })
    const nudgeOf = (reply: string, log: Parameters<typeof checkReply>[1]) => {
      const verdict = checkReply(reply, log)
      return verdict.action === 'retry' ? verdict.nudge : null
    }

    test('the sentence is backed by the expense that was recorded', () => {
      for (const reply of [
        'Đã chuyển 2.000.000đ cho mẹ.',
        '✅ Đã chuyển 2.000.000đ cho mẹ – Quà tặng – ví VPB.\nGõ *hoàn tác* nếu sai.',
        'Mình đã chuyển khoản chi 2.000.000 đ cho chị Lan rồi nhé.',
      ]) {
        expect(checkReply(reply, [expense('2.000.000')]).action).toBe('accept')
        expect(finalizeReply(reply, [expense('2.000.000')])).toBe(reply)
      }
      expect(checkReply('Đã chuyển 2.000.000đ cho mẹ.\nĐã chuyển 500.000đ cho em.', [expense('2.000.000'), expense('500.000')]).action).toBe('accept')
    })

    test('claims without a matching expense are still caught', () => {
      const claims: Array<[string, Parameters<typeof checkReply>[1]]> = [
        ['Đã chuyển 2.000.000đ cho mẹ.', []],
        ['Đã chuyển 2.000.000đ cho mẹ.', readOnly],
        ['Đã chuyển 2.000.000đ cho mẹ.', [{ name: 'create_transaction', ok: false }]],
        ['Đã chuyển 2.000.000đ cho mẹ.', [expense('45.000')]], // khoản khác
        ['Đã chuyển 2.000.000đ cho mẹ.', [expense('12.000.000')]],
        ['Đã chuyển tiền cho mẹ.', [expense('2.000.000')]], // không nói số tiền nên không đối chiếu được
        ['Đã chuyển 2.000.000đ cho mẹ và 500.000đ cho em.', [expense('2.000.000')]],
        ['Đã chuyển 2.000.000đ cho mẹ. Mình đã chuyển 2.000.000đ sang VPB.', [expense('2.000.000')]],
        ['⇄ Đã chuyển 2.000.000đ: VPB → Tiền mặt.', [expense('2.000.000')]],
        ['Đã chuyển 2.000.000đ từ VPB sang Techcombank cho bạn.', [expense('2.000.000')]],
        ['Đã rút 2.000.000đ về tiền mặt.', [expense('2.000.000')]],
      ]
      for (const [reply, log] of claims) {
        expect([reply, checkReply(reply, log).action]).toEqual([reply, 'retry'])
        expect(finalizeReply(reply, log)).not.toBe(reply)
      }
    })

    test('other ways of naming a destination account, and numbers in category names, do not count', () => {
      for (const link of ['qua', 'đến', 'tới', '->']) {
        const reply = `Đã chuyển 2.000.000đ từ VPB ${link} Tiền mặt cho bạn.`
        expect([reply, checkReply(reply, [expense('2.000.000')]).action]).toEqual([reply, 'retry'])
      }
      expect(checkReply('Đã chuyển 2.000.000đ cho mẹ hôm qua.', [expense('2.000.000')]).action).toBe('accept')
      const named = [{ name: 'create_transaction', ok: true, summary: 'Chi 45.000đ - Quỹ 500.000đ' }]
      expect(checkReply('Đã chuyển 500.000đ cho mẹ.', named).action).toBe('retry')
      expect(checkReply('Đã chuyển 45.000đ cho mẹ.', named).action).toBe('accept')
    })

    test('the retry never asks for a second write of something already recorded', () => {
      const transfer = { name: 'create_transfer', ok: true, summary: 'Đã chuyển 2.000.000đ: VPB → Tiền mặt' }
      for (const [reply, log] of [
        ['Đã nộp 2.000.000đ tiền học.', [expense('2.000.000')]],
        ['Đã ghi: chuyển 2.000.000đ VPB → Tiền mặt.', [transfer]],
      ] as const) {
        const nudge = nudgeOf(reply, [...log])
        expect(nudge).toContain(log[0].summary)
        expect(nudge).toMatch(/không (được )?ghi lại/i)
        expect(nudge).not.toMatch(/ngay bây giờ/)
      }
      // Chưa ghi gì thì vẫn nhắc gọi tool như cũ.
      expect(nudgeOf('Đã rút 2.000.000đ về tiền mặt.', [])).toMatch(/Hãy gọi create_transfer ngay bây giờ/)
      expect(nudgeOf('Đã ghi: chi 45.000đ.', [])).toMatch(/Hãy gọi create_transaction ngay bây giờ/)
    })
  })

  test('action notes are recorded for history and never shown to the user', () => {
    expect(buildActionNote(created)).toBe('[Hệ thống ghi nhận: create_transaction thành công (id tx-1)]')
    expect(buildActionNote([])).toMatch(/không gọi công cụ nào/)
    expect(stripActionNotes('Đã ghi xong.\n[Hệ thống ghi nhận: create_transaction thành công]')).toBe('Đã ghi xong.')
  })
})
