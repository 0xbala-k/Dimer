import { storage } from './storage'
import { supabase } from './supabase'
import type { WhoopData } from './types'
import { summarizeCycles, type CycleRecord } from './whoopCycles'
import type { RecoveryRecord, SleepRecord } from './whoopBody'
import { localDayBounds, withTimeout } from './date'

export const DISCOVERY = {
  authorizationEndpoint: 'https://api.prod.whoop.com/oauth/oauth2/auth',
  tokenEndpoint: 'https://api.prod.whoop.com/oauth/oauth2/token',
}

const KEYS = {
  accessToken: 'whoop_access_token',
  refreshToken: 'whoop_refresh_token',
  expiresAt: 'whoop_expires_at',
  userId: 'whoop_user_id',
}

/**
 * All Whoop traffic goes through the whoop-proxy edge function: Whoop sends
 * no CORS headers so the browser can't call it directly, and the proxy holds
 * the client secret server-side. It always responds 200 with Whoop's real
 * { status, body } tucked inside.
 */
const PROXY_TIMEOUT_MS = 15_000

async function whoopProxy(body: object): Promise<{ status: number; body: any } | null> {
  try {
    // Bounded: an unreachable Supabase project (e.g. paused) must not leave
    // the app stuck on a blank screen waiting for this call.
    const { data, error } = await withTimeout(
      supabase.functions.invoke('whoop-proxy', { body }),
      PROXY_TIMEOUT_MS,
      'whoop_proxy_timeout',
    )
    if (error || typeof data?.status !== 'number') {
      console.error('[Whoop] proxy failed:', error ?? data)
      return null
    }
    return data as { status: number; body: any }
  } catch (e) {
    console.error('[Whoop] proxy failed:', e)
    return null
  }
}

/** Thrown when Whoop rejects our tokens; the fix is to reconnect Whoop. */
export class WhoopAuthError extends Error {
  constructor(message = 'whoop_auth') {
    super(message)
    this.name = 'WhoopAuthError'
  }
}

/**
 * Thrown when Whoop refuses recovery or sleep. Usually the tokens predate the
 * read:recovery / read:sleep scopes: cycles still work, and reconnecting Whoop
 * grants the rest. Deliberately not a WhoopAuthError.
 */
export class WhoopScopeError extends Error {
  constructor(message = 'whoop_scope') {
    super(message)
    this.name = 'WhoopScopeError'
  }
}

export async function saveWhoopTokens(params: {
  access_token: string
  refresh_token: string
  expires_in: number
}) {
  const expiresAt = Date.now() + params.expires_in * 1000
  await Promise.all([
    storage.setItem(KEYS.accessToken, params.access_token),
    storage.setItem(KEYS.refreshToken, params.refresh_token),
    storage.setItem(KEYS.expiresAt, String(expiresAt)),
  ])
}

export async function clearWhoopTokens() {
  await Promise.all([
    storage.removeItem(KEYS.accessToken),
    storage.removeItem(KEYS.refreshToken),
    storage.removeItem(KEYS.expiresAt),
    storage.removeItem(KEYS.userId),
  ])
}

/**
 * Exchanges an authorization code for tokens (via the proxy, which adds the
 * client credentials) and persists them. Returns whether login succeeded.
 */
export type ExchangeResult =
  | { ok: true }
  | { ok: false; reason: 'proxy_unreachable' | 'whoop_rejected' | 'missing_secrets'; detail?: string }

export async function exchangeWhoopCode(params: {
  code: string
  redirect_uri: string
  code_verifier: string
}): Promise<ExchangeResult> {
  const res = await whoopProxy({
    action: 'token',
    params: { grant_type: 'authorization_code', ...params },
  })
  console.log('[Whoop] token status:', res?.status ?? 'proxy failed')
  if (!res) return { ok: false, reason: 'proxy_unreachable' }
  if (res.body?.error === 'missing_whoop_secrets') return { ok: false, reason: 'missing_secrets' }
  const tokens = res.status === 200 ? res.body : null
  if (!tokens?.access_token || !tokens?.refresh_token) {
    const detail = typeof res.body === 'object'
      ? res.body?.error_description ?? res.body?.error
      : undefined
    return { ok: false, reason: 'whoop_rejected', detail: detail ? String(detail) : `HTTP ${res.status}` }
  }
  await saveWhoopTokens(tokens)
  return { ok: true }
}

let _authCheckPromise: Promise<string | null> | null = null

async function _getValidAccessToken(): Promise<string | null> {
  const [token, refreshToken, expiresAtStr] = await Promise.all([
    storage.getItem(KEYS.accessToken),
    storage.getItem(KEYS.refreshToken),
    storage.getItem(KEYS.expiresAt),
  ])

  if (!token) return null

  const expiresAt = Number(expiresAtStr ?? '0')
  const fiveMinutes = 5 * 60 * 1000
  if (Date.now() < expiresAt - fiveMinutes) return token

  if (!refreshToken) return null
  try {
    const res = await whoopProxy({
      action: 'token',
      params: { grant_type: 'refresh_token', refresh_token: refreshToken },
    })
    if (!res || res.status !== 200) {
      console.log('[Whoop] refresh failed:', res?.status ?? 'proxy failed')
      return null
    }
    const data = res.body
    if (!data?.access_token) return null
    await saveWhoopTokens(data)
    return data.access_token
  } catch {
    return null
  }
}

export function getValidAccessToken(): Promise<string | null> {
  if (!_authCheckPromise) {
    _authCheckPromise = _getValidAccessToken().finally(() => {
      _authCheckPromise = null
    })
  }
  return _authCheckPromise
}

async function whoopRequest(path: string): Promise<{ ok: boolean; status: number; data: any }> {
  const token = await getValidAccessToken()
  if (!token) throw new WhoopAuthError('no_token')
  const res = await whoopProxy({ action: 'api', path, access_token: token })
  if (!res) throw new Error('proxy_failed')
  return { ok: res.status >= 200 && res.status < 300, status: res.status, data: res.body }
}

async function whoopGet(path: string) {
  const res = await whoopRequest(path)
  if (res.status === 401) throw new WhoopAuthError()
  return res
}

export async function fetchTodayWhoopData(): Promise<WhoopData> {
  // Local day, not the UTC day: the UTC date flips mid-afternoon in California.
  const { start, end } = localDayBounds()

  const res = await whoopGet(`/cycle?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`)
  if (!res.ok) throw new Error(`Whoop API error: ${res.status}`)

  const cycles: CycleRecord[] = res.data.records ?? []
  return summarizeCycles(cycles)
}

type Page<T> = { records: T[]; next_token?: string | null }

function pagePath(collection: string, startIso: string, nextToken?: string): string {
  const path = `${collection}?start=${encodeURIComponent(startIso)}&limit=25`
  return nextToken ? `${path}&nextToken=${encodeURIComponent(nextToken)}` : path
}

export async function fetchCyclesPage(startIso: string, nextToken?: string): Promise<Page<CycleRecord>> {
  const res = await whoopGet(pagePath('/cycle', startIso, nextToken))
  if (!res.ok) throw new Error(`Whoop API error: ${res.status}`)
  return { records: res.data?.records ?? [], next_token: res.data?.next_token ?? null }
}

async function fetchScopedPage<T>(collection: string, startIso: string, nextToken?: string): Promise<Page<T>> {
  const res = await whoopRequest(pagePath(collection, startIso, nextToken))
  if (res.status === 401 || res.status === 403) throw new WhoopScopeError()
  if (!res.ok) throw new Error(`Whoop API error: ${res.status}`)
  return { records: res.data?.records ?? [], next_token: res.data?.next_token ?? null }
}

/** Needs the read:recovery scope. */
export function fetchRecoveryPage(startIso: string, nextToken?: string): Promise<Page<RecoveryRecord>> {
  return fetchScopedPage('/recovery', startIso, nextToken)
}

/** Needs the read:sleep scope. */
export function fetchSleepPage(startIso: string, nextToken?: string): Promise<Page<SleepRecord>> {
  return fetchScopedPage('/activity/sleep', startIso, nextToken)
}
