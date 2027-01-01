-- Số dư do chạy bù giao dịch định kỳ ghi nhầm vào ngày cũ: chuyển về ngày thật sự ghi (giờ VN).
UPDATE `asset_history` SET `date` = date(`created_at`, '+7 hours')
WHERE `date` < date(`created_at`, '+7 hours') AND EXISTS (
  SELECT 1 FROM `transactions` t
  WHERE t.`asset_id` = `asset_history`.`asset_id` AND t.`date` = `asset_history`.`date` AND t.`recurring_template_id` IS NOT NULL
);
--> statement-breakpoint
-- Tài sản có từ trước chưa có mốc ở tháng nó được tạo: thêm mốc bằng giá trị sớm nhất đã biết.
INSERT INTO `asset_history` (`id`, `asset_id`, `date`, `value`, `created_at`)
SELECT lower(hex(randomblob(16))), a.`id`, date(a.`created_at`, '+7 hours'),
  coalesce((SELECT h.`value` FROM `asset_history` h WHERE h.`asset_id` = a.`id` ORDER BY h.`date`, h.`created_at`, h.`rowid` LIMIT 1), a.`current_value`),
  a.`created_at`
FROM `assets` a
WHERE NOT EXISTS (
  SELECT 1 FROM `asset_history` h
  WHERE h.`asset_id` = a.`id` AND substr(h.`date`, 1, 7) <= strftime('%Y-%m', a.`created_at`, '+7 hours')
);
--> statement-breakpoint
-- Giá trị từng sửa qua form mà không ghi lịch sử: thêm mốc giá trị hiện tại vào ngày cập nhật cuối.
INSERT INTO `asset_history` (`id`, `asset_id`, `date`, `value`)
SELECT lower(hex(randomblob(16))), a.`id`, max(latest.`date`, date(a.`updated_at`, '+7 hours')), a.`current_value`
FROM `assets` a
JOIN `asset_history` latest ON latest.`rowid` = (
  SELECT h.`rowid` FROM `asset_history` h WHERE h.`asset_id` = a.`id` ORDER BY h.`date` DESC, h.`created_at` DESC, h.`rowid` DESC LIMIT 1
)
WHERE latest.`value` <> a.`current_value`;
