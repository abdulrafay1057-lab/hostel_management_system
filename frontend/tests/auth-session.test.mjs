import assert from 'node:assert/strict'
import test from 'node:test'
import { API_BASE, API_URL, authApi, getToken, normalizeApiBaseUrl, registerUnauthorizedHandler, setToken } from '../src/lib/api.ts'
import { isLoginPasswordValid, isNewPasswordValid, passwordCharacterCount } from '../src/lib/password.ts'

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
