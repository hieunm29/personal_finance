interface Props {
  name: string
  isPending: boolean
  onConfirm: (removeHistory: boolean) => void
  onCancel: () => void
}

export default function DeleteAssetDialog({ name, isPending, onConfirm, onCancel }: Props) {
  return (
    <div
      className="asset-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => { if (event.currentTarget === event.target && !isPending) onCancel() }}
    >
      <section className="asset-form-modal" role="dialog" aria-modal="true" aria-labelledby="asset-delete-title">
        <header>
          <h2 id="asset-delete-title">Xóa "{name}"?</h2>
        </header>
        <div className="asset-form-body">
          <p className="text-sm text-gray-700">
            <strong>Đã bán, tất toán hoặc trả hết:</strong> giữ lịch sử. Tài sản ròng các tháng trước không đổi.
          </p>
          <p className="text-sm text-gray-700">
            <strong>Nhập nhầm:</strong> xóa cả lịch sử. Giá trị của nó cũng biến mất khỏi các tháng trước.
          </p>
          <div className="flex flex-wrap justify-end gap-3">
            <button
              type="button"
              onClick={onCancel}
              disabled={isPending}
              className="rounded-md border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="button"
              onClick={() => onConfirm(true)}
              disabled={isPending}
              className="rounded-md border border-red-300 px-4 py-2 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50"
            >
              Xóa cả lịch sử
            </button>
            <button
              type="button"
              onClick={() => onConfirm(false)}
              disabled={isPending}
              className="rounded-md bg-red-500 px-4 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50"
            >
              Xóa, giữ lịch sử
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
