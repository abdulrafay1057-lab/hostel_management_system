import assert from 'node:assert/strict'
import test from 'node:test'
import { API_BASE, API_URL, authApi, getToken, normalizeApiBaseUrl, registerUnauthorizedHandler, setToken } from '../src/lib/api.ts'
import { isLoginPasswordValid, isNewPasswordValid, passwordCharacterCount } from '../src/lib/password.ts'
import { createSessionLogout } from '../src/lib/sessionLogout.ts'

const storage = new Map()
globalThis.localStorage = {
  getItem(key) { return storage.get(key) ?? null },
  setItem(key, value) { storage.set(key, String(value)) },
  removeItem(key) { storage.delete(key) },
}

const jsonResponse = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

test('API base URL defaults for development and normalizes configured API paths', () => {
  assert.equal(normalizeApiBaseUrl(), 'http://localhost:5000/api')
  assert.equal(API_BASE, 'http://localhost:5000/api')
  assert.equal(normalizeApiBaseUrl('https://api.example.test'), 'https://api.example.test/api')
  assert.equal(normalizeApiBaseUrl('https://api.example.test/'), 'https://api.example.test/api')
  assert.equal(normalizeApiBaseUrl('https://api.example.test/api/'), 'https://api.example.test/api')
  assert.equal(normalizeApiBaseUrl('https://api.example.test/api/api'), 'https://api.example.test/api')
  assert.equal(normalizeApiBaseUrl('https://api.example.test/hms/'), 'https://api.example.test/hms/api')
  assert.equal(API_URL, `${API_BASE}/students`)
})

test('frontend password validation mirrors server code-point limits and legacy login bound', () => {
  assert.equal(passwordCharacterCount('🔐'.repeat(15)), 15)
  assert.equal(isNewPasswordValid('a'.repeat(14)), false)
  assert.equal(isNewPasswordValid('a'.repeat(15)), true)
  assert.equal(isNewPasswordValid('a'.repeat(128)), true)
  assert.equal(isNewPasswordValid('a'.repeat(129)), false)
  assert.equal(isNewPasswordValid(new String('a'.repeat(20))), false)
  assert.equal(isLoginPasswordValid('legacy-short'), true)
  assert.equal(isLoginPasswordValid('a'.repeat(1025)), false)
})

test('authenticated 401 clears the token and notifies the auth state handler once', async () => {
  let user = { role: 'admin' }
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => {
    notifications += 1
    user = null
  })
  setToken('expired-token')
  globalThis.fetch = async () => jsonResponse(401, { message: 'Authentication required.' })
  try {
    const results = await Promise.allSettled([authApi.me(), authApi.me()])
    assert.ok(results.every((result) => result.status === 'rejected'))
    assert.equal(getToken(), null)
    assert.equal(user, null)
    assert.equal(notifications, 1)
  } finally {
    unregister()
  }
})

test('a delayed 401 for an old token preserves the newer authenticated session', async () => {
  let resolveOldRequest
  let user = { _id: 'user-a', role: 'admin' }
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => {
    notifications += 1
    user = null
  })
  setToken('token-a')
  globalThis.fetch = () => new Promise((resolve) => { resolveOldRequest = resolve })
  try {
    const oldRequest = authApi.me()
    await Promise.resolve()

    globalThis.fetch = async () => jsonResponse(200, {
      token: 'token-b',
      user: { _id: 'user-b', name: 'Staff User', email: 'new-user@example.test', role: 'staff' },
    })
    const login = await authApi.login('new-user@example.test', 'password')
    setToken(login.token)
    user = login.user

    resolveOldRequest(jsonResponse(401, { message: 'Authentication required.' }))
    await assert.rejects(oldRequest, (error) => error.status === 401)

    assert.equal(getToken(), 'token-b')
    assert.deepEqual(user, { _id: 'user-b', name: 'Staff User', email: 'new-user@example.test', role: 'staff' })
    assert.equal(notifications, 0)
  } finally {
    unregister()
  }
})

test('a 401 for the current newer token still invalidates that session', async () => {
  let user = { _id: 'user-b', role: 'staff' }
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => {
    notifications += 1
    user = null
  })
  setToken('token-b')
  globalThis.fetch = async () => jsonResponse(401, { message: 'Authentication required.' })
  try {
    await assert.rejects(authApi.me(), (error) => error.status === 401)
    assert.equal(getToken(), null)
    assert.equal(user, null)
    assert.equal(notifications, 1)
  } finally {
    unregister()
  }
})

test('403 preserves the authenticated session and does not notify the handler', async () => {
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => { notifications += 1 })
  setToken('valid-token')
  globalThis.fetch = async () => jsonResponse(403, { message: 'Forbidden.' })
  try {
    await assert.rejects(authApi.me(), (error) => error.status === 403)
    assert.equal(getToken(), 'valid-token')
    assert.equal(notifications, 0)
  } finally {
    unregister()
  }
})

test('network and server failures preserve the token and do not notify the handler', async () => {
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => { notifications += 1 })
  setToken('valid-token')
  try {
    globalThis.fetch = async () => jsonResponse(500, { message: 'Server error.' })
    await assert.rejects(authApi.me(), (error) => error.status === 500)
    assert.equal(getToken(), 'valid-token')

    globalThis.fetch = async () => { throw new Error('network unavailable') }
    await assert.rejects(authApi.me(), (error) => error.network === true)
    assert.equal(getToken(), 'valid-token')
    assert.equal(notifications, 0)
  } finally {
    unregister()
  }
})

test('login 401 does not invalidate an existing session or notify the handler', async () => {
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => { notifications += 1 })
  setToken('prior-token')
  globalThis.fetch = async () => jsonResponse(401, { message: 'Invalid email or password.' })
  try {
    await assert.rejects(authApi.login('user@example.test', 'bad-password'), (error) => error.status === 401)
    assert.equal(getToken(), 'prior-token')
    assert.equal(notifications, 0)
  } finally {
    unregister()
  }
})

test('logout calls POST /auth/logout with the captured current Bearer token', async () => {
  const calls = []
  setToken('active-session-token')
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return jsonResponse(200, { success: true, message: 'Signed out.' })
  }
  try {
    await authApi.logout(getToken())
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${API_BASE}/auth/logout`)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers.Authorization, 'Bearer active-session-token')
    assert.equal(calls[0].init.body, undefined)
    assert.equal(getToken(), 'active-session-token', 'the API call alone does not claim local logout')
  } finally { setToken(null) }
})

test('logout failure retains the local session and never reports successful revocation', async () => {
  let cleared = 0
  let failure = null
  setToken('active-session-token')
  globalThis.fetch = async () => jsonResponse(503, { message: 'Unavailable.' })
  const logout = createSessionLogout({
    currentToken: getToken,
    revoke: (token) => authApi.logout(token),
    onSuccess: () => { cleared += 1 },
    onFailure: (_token, error) => { failure = error },
  })
  try {
    await logout()
    assert.equal(getToken(), 'active-session-token')
    assert.equal(cleared, 0)
    assert.equal(failure?.status, 503)
  } finally { setToken(null) }
})

test('duplicate logout calls share one in-flight server revocation request', async () => {
  let finishRequest
  let requests = 0
  let clears = 0
  setToken('active-session-token')
  const logout = createSessionLogout({
    currentToken: getToken,
    revoke: async () => {
      requests += 1
      await new Promise((resolve) => { finishRequest = resolve })
    },
    onSuccess: () => { clears += 1; setToken(null) },
    onFailure: () => assert.fail('logout should succeed'),
  })
  const first = logout()
  const second = logout()
  assert.strictEqual(second, first)
  assert.equal(requests, 1)
  finishRequest()
  await Promise.all([first, second])
  assert.equal(clears, 1)
})

test('a delayed successful logout cannot clear a newer authenticated session', async () => {
  let finishRequest
  let clears = 0
  let failures = 0
  setToken('old-session-token')
  const logout = createSessionLogout({
    currentToken: getToken,
    revoke: () => new Promise((resolve) => { finishRequest = resolve }),
    onSuccess: () => { clears += 1; setToken(null) },
    onFailure: () => { failures += 1 },
  })
  const pending = logout()
  setToken('new-session-token')
  finishRequest()
  await pending
  assert.equal(getToken(), 'new-session-token')
  assert.equal(clears, 0)
  assert.equal(failures, 0)
})

test('a delayed 401 from logout for an old token preserves a newly established session', async () => {
  let resolveLogout
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => { notifications += 1 })
  setToken('old-session-token')
  globalThis.fetch = () => new Promise((resolve) => { resolveLogout = resolve })
  try {
    const pending = authApi.logout('old-session-token')
    await Promise.resolve()
    setToken('new-session-token')
    resolveLogout(jsonResponse(401, { message: 'Authentication required.' }))
    await assert.rejects(pending, (error) => error.status === 401)
    assert.equal(getToken(), 'new-session-token')
    assert.equal(notifications, 0)
  } finally { unregister(); setToken(null) }
})

test('expired and revoked session 401 responses use the central invalidation handler', async () => {
  let notifications = 0
  const unregister = registerUnauthorizedHandler(() => { notifications += 1 })
  try {
    for (const message of ['Session expired.', 'Session revoked.']) {
      setToken(`session-${notifications}`)
      globalThis.fetch = async () => jsonResponse(401, { message })
      await assert.rejects(authApi.me(), (error) => error.status === 401)
      assert.equal(getToken(), null)
    }
    assert.equal(notifications, 2)
  } finally { unregister(); setToken(null) }
})
