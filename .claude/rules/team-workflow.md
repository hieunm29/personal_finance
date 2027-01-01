# Quy trình team

Áp dụng cho mọi yêu cầu thay đổi code. Câu hỏi, khảo sát hay sửa tài liệu thì không cần gọi team. Quy tắc "không tự ý triển khai code" trong `CLAUDE.md` vẫn giữ: quy trình chỉ bắt đầu khi người dùng đã yêu cầu thay đổi.

Claude chính của phiên là người điều phối. Nếu bạn là subagent, chỉ làm phần của mình, không gọi agent khác, và không cần đọc toàn bộ memory-bank vì điều phối đã đọc và gửi phần liên quan.

| Agent | Model | Việc |
|---|---|---|
| `architect` | Opus 5.6, high | Kiến trúc, checklist, bộ test nghiệm thu |
| `coder` (một hoặc nhiều) | Sonnet 5.6, high | Làm các mục checklist |
| `reviewer` | Opus 5.6, high | Review, không sửa code |

Team này thay cho `backend-architect`, `frontend-developer`, `test-engineer` và `code-reviewer` trong quy trình. Chỉ dùng các agent cũ khi người dùng gọi tên.

## Các bước
1. **Thiết kế.** Điều phối đọc memory-bank, gửi yêu cầu gốc và ngữ cảnh liên quan cho `architect`, rồi xem lại kiến trúc, checklist và test. Câu hỏi làm thay đổi mục tiêu thì hỏi người dùng.
2. **Code.** Giao checklist cho `coder`, kèm kiến trúc, file được sửa và test phải pass. Chỉ chạy song song các mục không chung file và không phụ thuộc nhau. Chỉ architect được sửa test nghiệm thu.
3. **Kiểm tra.** Khi các coder xong, điều phối tự chạy toàn bộ test (lệnh ở cuối file), `bun run typecheck`, và `bun run build` nếu có sửa web. Còn fail thì chưa được coi là xong: lỗi code trả lại coder; nếu coder báo test hoặc thiết kế sai kèm bằng chứng thì chuyển architect quyết định.
4. **Review.** Gửi `reviewer` yêu cầu gốc, kiến trúc, checklist và phạm vi diff. Nếu CẦN SỬA, gửi các điểm "Phải sửa" về code cho coder, về test hoặc kiến trúc cho architect, chạy lại bước 3 rồi review lại. Sau 3 vòng sửa ở bước 3 hoặc bước 4 mà vẫn chưa đạt thì dừng và báo người dùng.
5. **Kết thúc.** Chỉ xong khi test pass và reviewer kết luận ĐẠT. Điều phối cập nhật memory-bank nếu thay đổi đáng kể, commit lên nhánh riêng, mở pull request và báo kết quả. Người dùng quyết định merge.

## Điều dễ sai
- Tiền lưu dạng integer bằng VND x100. Tool của bot AI nhận VND nguyên và tự đổi (`apps/server/src/ai/tools/helpers.ts`).
- Dữ liệu app khóa theo `user_profiles.id`, không phải auth user id. Service nhận `authUserId` rồi tự đổi. Mọi truy vấn phải lọc theo chủ sở hữu.
- Tài khoản thu chi là `assets` loại cash hoặc bank, truyền qua field `walletId` dạng `asset-<uuid>`. Bảng `wallets` là di sản.
- Tạo, sửa, xóa giao dịch phải đi qua `transactionService`, vì nó cập nhật số dư và `asset_history`. Ngoại lệ: `recurringService` tự ghi giao dịch và số dư khi chạy định kỳ, nên đổi cách tính số dư thì phải sửa cả hai nơi.
- Chuyển khoản là một dòng giao dịch (`asset_id` sang `to_asset_id`), không tính vào thu hay chi, không sửa được.
- Không sửa file migration đã có: `db/migrate.ts` kiểm tra hash và từ chối chạy trên DB đã áp dụng file đó. Tạo migration mới.
- `bun run build` làm thay đổi `apps/web/*.tsbuildinfo` đang được git theo dõi. Khôi phục hai file này trước khi commit.
- `doc/prototype/` mà `layout-design.md` nhắc tới không có trong repo. Dùng giao diện hiện tại và mockup `UI/*-redesign.html` làm tham chiếu; không tự ý đổi giao diện. Hai nguồn này khác nhau thì hỏi người dùng.
- Chạy toàn bộ test bằng `DATABASE_URL=file:$(mktemp -d)/test.db bun test`. Nếu không đặt biến này, `dashboardService.test.ts` mở DB mặc định `apps/server/data/app.db`.
