export type SessionLogoutOptions = {
  currentToken: () => string | null
  revoke: (token: string) => Promise<void>
  onStart?: (token: string) => void
  onSuccess: (token: string) => void
  onFailure: (token: string, error: unknown) => void
  onFinish?: (token: string) => void
  onMissingToken?: () => void
}

export function createSessionLogout({
  currentToken,
  revoke,
  onStart,
  onSuccess,
  onFailure,
  onFinish,
  onMissingToken,
}: SessionLogoutOptions) {
  const inFlight = new Map<string, Promise<void>>()

  return function logout(): Promise<void> {
    const token = currentToken()
    if (!token) {
      onMissingToken?.()
      return Promise.resolve()
    }

    const existing = inFlight.get(token)
    if (existing) return existing

    onStart?.(token)
    const operation = (async () => {
      try {
        await revoke(token)
        if (currentToken() === token) onSuccess(token)
      } catch (error) {
        if (currentToken() === token) onFailure(token, error)
      } finally {
        if (currentToken() === token) onFinish?.(token)
        inFlight.delete(token)
      }
    })()
    inFlight.set(token, operation)
    return operation
  }
}
