const EMAIL_TAKEN_CODES = new Set(['USER_ALREADY_EXISTS', 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'])

/** Câu báo lỗi hiện ở trang Đăng ký. */
export function signUpErrorMessage(error: { code?: string; message?: string }): string {
  if (error.code && EMAIL_TAKEN_CODES.has(error.code)) return 'Email này đã được đăng ký'
  return error.message ?? 'Đã có lỗi xảy ra, vui lòng thử lại'
}
