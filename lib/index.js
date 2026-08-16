// dsh-per-turn-stats — Host half.
// Serves per-message token usage by reading the persisted session logs on
// demand. The client slot fetches /api/per-turn-stats/message/<messageId>
// and renders a per-turn stats line: "145 in · 400 out · 226,176 cache R".
//
// Why log-reading instead of live events:
// - assistant/message usage is authoritative and durable in session.jsonl.zstd
// - no event-name guessing, no projection plumbing, no session enumeration
// - works for historical messages too (old turns get their stats back)
//
// Verified facts:
// - session logs live at ~/.dsh/sessions/--<cwd>--/<session-id>/session.jsonl.zstd
//   (zstd, one JSON line per frame)
// - assistant/message rows carry data.usage =
//   { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens? } and
//   data.message.id = the assistant message UUID
// - webServer.register({ kind: 'exact'|'prefix', path, handler }); prefix
//   paths match WITHOUT trailing slash (startsWith(prefix + '/'))

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'

export const name = 'dsh-per-turn-stats'

const SESSIONS_ROOT = join(homedir(), '.dsh', 'sessions')
// messageId -> { usage, sessionId, fileName } cache (bounded)
const usageCache = new Map()
const CACHE_MAX = 2000

function formatNumber(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K'
  return String(n)
}

function formatCost(cost) {
  if (cost <= 0) return '$0.000'
  if (cost < 0.01) return '$' + cost.toFixed(4)
  return '$' + cost.toFixed(3)
}

function computeCost(usage, pricing) {
  if (!pricing) return 0
  return ((usage.inputTokens ?? 0) / 1e6 * (pricing.input ?? 0))
    + ((usage.outputTokens ?? 0) / 1e6 * (pricing.output ?? 0))
    + ((usage.cacheReadTokens ?? 0) / 1e6 * (pricing.cacheRead ?? 0))
}

function formatLine(usage, pricing) {
  const parts = [
    `${formatNumber(usage.inputTokens ?? 0)} in`,
    `${formatNumber(usage.outputTokens ?? 0)} out`,
  ]
  if (usage.cacheReadTokens) parts.push(`${formatNumber(usage.cacheReadTokens)} cache R`)
  if (usage.cacheWriteTokens) parts.push(`${formatNumber(usage.cacheWriteTokens)} cache W`)
  if (pricing) parts.push(`${formatCost(computeCost(usage, pricing))}`)
  return parts.join(' · ')
}

function json(res, code, obj) {
  try {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(obj))
  } catch { /* client disconnected */ }
}

// Cache a lookup result.
function remember(messageId, found) {
  usageCache.set(messageId, found)
  if (usageCache.size > CACHE_MAX) {
    const first = usageCache.keys().next().value
    if (first !== undefined) usageCache.delete(first)
  }
}

const ZSTD = process.env.PER_TURN_ZSTD || 'C:\\msys64\\ucrt64\\bin\\zstd.exe'

// Scan session logs newest-first (serial, cached). New messages live in the
// most recent session, so first-hit is typically <1s.
function findUsage(messageId, callback) {
  if (usageCache.has(messageId)) {
    callback(usageCache.get(messageId))
    return
  }
  try {
    const logs = []
    const cwdDirs = existsSync(SESSIONS_ROOT) ? readdirSync(SESSIONS_ROOT) : []
    for (const cwdDir of cwdDirs) {
      const cwdPath = join(SESSIONS_ROOT, cwdDir)
      const sessionDirs = existsSync(cwdPath) ? readdirSync(cwdPath) : []
      for (const sessionDir of sessionDirs) {
        const logPath = join(cwdPath, sessionDir, 'session.jsonl.zstd')
        if (existsSync(logPath)) {
          let mtime = 0
          try { mtime = statSync(logPath).mtimeMs } catch { /* ignore */ }
          logs.push({ logPath, mtime })
        }
      }
    }
    // newest-first; new messages are almost always in the newest session
    logs.sort((a, b) => b.mtime - a.mtime)
    let idx = 0
    const next = () => {
      if (idx >= logs.length) {
        remember(messageId, null)
        return callback(null)
      }
      const { logPath } = logs[idx++]
      scanLog(logPath, messageId, (found) => {
        if (found) {
          remember(messageId, found)
          return callback(found)
        }
        next()
      })
    }
    next()
  } catch {
    callback(null)
  }
}

// Decompress + scan one session log (async, child process for zstd).
function scanLog(logPath, messageId, done) {
  execFile(ZSTD, ['-d', '-c', '-q', logPath], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024, // allow big sessions (50MB+)
    timeout: 30000,
    windowsHide: true,
  }, (err, stdout) => {
    if (err || !stdout) return done(null)
    try {
      const text = stdout
      const needle = '"id":"' + messageId + '"'
      let idx = 0
      const nl = '\n'
      while ((idx = text.indexOf('assistant/message', idx)) !== -1) {
        const lineStart = text.lastIndexOf(nl, idx) + 1
        const lineEnd = text.indexOf(nl, idx)
        const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
        if (line.indexOf(needle) === -1) {
          idx = lineEnd === -1 ? text.length : lineEnd + 1
          continue
        }
        try {
          const d = JSON.parse(line)
          const usage = d.data && d.data.usage
          if (usage) {
            return done({
              usage: {
                inputTokens: usage.inputTokens ?? 0,
                outputTokens: usage.outputTokens ?? 0,
                cacheReadTokens: usage.cacheReadTokens ?? 0,
                cacheWriteTokens: usage.cacheWriteTokens ?? 0,
              },
            })
          }
        } catch { /* skip malformed line */ }
        idx = lineEnd === -1 ? text.length : lineEnd + 1
      }
      done(null)
    } catch {
      done(null)
    }
  })
}

export function apply(ctx, config = {}) {
  const enabled = config.enabled !== false
  if (!enabled) return
  const pricing = config.pricing || null

  const webServer = ctx.get('webServer')
  const disposers = []
  if (webServer && typeof webServer.register === 'function') {
    try {
      disposers.push(webServer.register({
        kind: 'exact',
        path: '/api/per-turn-stats/ping',
        handler: (req, res) => json(res, 200, { ok: true }),
      }))
      disposers.push(webServer.register({
        kind: 'prefix',
        path: '/api/per-turn-stats/message',
        handler: (req, res) => {
          const messageId = new URL(req.url ?? '/', 'http://x').pathname
            .slice('/api/per-turn-stats/message/'.length)
            .split('/')[0]
          if (!messageId) return json(res, 400, { error: 'missing messageId' })
          findUsage(messageId, (found) => {
            if (!found) return json(res, 404, { error: 'no usage' })
            return json(res, 200, { usage: found.usage, line: formatLine(found.usage, pricing) })
          })
        },
      }))
          } catch (e) {
          }
  }

  ctx.effect(() => () => {
    for (const d of disposers) try { d() } catch { /* ignore */ }
  }, 'dsh-per-turn-stats: cleanup')
}

export const inject = ['webServer']
