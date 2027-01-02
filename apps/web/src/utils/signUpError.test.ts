import { expect, test } from 'bun:test'
import { signUpErrorMessage } from './signUpError'

const TAKEN = 'Email này đã được đăng ký'

test('E5 an email that is already used is explained in Vietnamese', () => {
  expect(signUpErrorMessage({ code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL', message: 'User already exists. Use another email.' })).toBe(TAKEN)
  expect(signUpErrorMessage({ code: 'USER_ALREADY_EXISTS', message: 'User already exists.' })).toBe(TAKEN)
})

test('other messages from the server are shown as they are', () => {
  expect(signUpErrorMessage({ code: 'SIGNUP_CLOSED', message: 'Máy chủ này không nhận đăng ký tài khoản mới.' })).toBe('Máy chủ này không nhận đăng ký tài khoản mới.')
  expect(signUpErrorMessage({})).toBe('Đã có lỗi xảy ra, vui lòng thử lại')
})
