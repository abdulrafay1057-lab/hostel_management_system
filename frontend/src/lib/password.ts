export const passwordCharacterCount = (value: unknown): number =>
  typeof value === 'string' ? Array.from(value).length : -1

export const isNewPasswordValid = (value: unknown): boolean => {
  const length = passwordCharacterCount(value)
  return length >= 15 && length <= 128
}

export const isLoginPasswordValid = (value: unknown): boolean => {
  const length = passwordCharacterCount(value)
  return length >= 1 && length <= 1024
}
