/**
 * Host half of the temporary-conversation plugin.
 *
 * The fixed "临时会话" workspace is the conversation's sidebar group. Every
 * newly created Session in that workspace receives its own child directory as
 * its actual working directory, so file operations stay isolated without
 * creating a new sidebar workspace for each conversation.
 */
import { mkdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

export const name = 'temp-session'
export const inject = ['webServer', 'workspaceRegistry', 'workingDirectory']

const ROUTE = '/temp-session/ensure'
const REQUEST_HEADER = 'x-dsh-temp-session'
const WORKSPACE_TITLE = '临时会话'
const DEFAULT_BASE_DIRECTORY = join(homedir(), 'Documents', 'deepseek-harness', 'temp')
const MAX_BODY_BYTES = 1024
const MAX_NAME_ATTEMPTS = 100

/** Normalize a path for the comparison only; the recorded path keeps its original spelling. */
function normalizeForCompare(path) {
  const normalized = resolve(path)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function samePath(left, right) {
  return normalizeForCompare(left) === normalizeForCompare(right)
}

function isWithin(parent, candidate) {
  const rel = relative(parent, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel)
}

function localFolderStamp(date = new Date()) {
  const part = value => String(value).padStart(2, '0')
  const day = `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`
  const time = `${part(date.getHours())}${part(date.getMinutes())}${part(date.getSeconds())}`
  return `${day}-${time}`
}

function isAlreadyExists(error) {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > MAX_BODY_BYTES) throw new RangeError('request body is too large')
    chunks.push(bytes)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function sendJson(res, status, body) {
  if (res.headersSent) return
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(payload))
  res.end(payload)
}

/**
 * Register the local workspace-creation endpoint and the per-Session working
 * directory assignment.
 * @param ctx - Host plugin context.
 * @param config - optional plugin configuration.
 */
export function apply(ctx, config = {}) {
  if (config === null || typeof config !== 'object') {
    throw new TypeError('temp-session: config must be an object')
  }
  if (config.baseDirectory !== undefined
    && (typeof config.baseDirectory !== 'string' || config.baseDirectory.trim() === ''
      || !isAbsolute(config.baseDirectory))) {
    throw new TypeError('temp-session: baseDirectory must be an absolute path')
  }

  const baseDirectory = resolve(config.baseDirectory ?? DEFAULT_BASE_DIRECTORY)
  let canonicalRoot
  let canonicalBase
  let ensureInFlight

  async function resolveCanonicalBase() {
    if (canonicalBase !== undefined) return canonicalBase
    try {
      canonicalBase = await realpath(baseDirectory)
      return canonicalBase
    } catch (_error) {
      // The directory may not exist before the first Temporary click.
      return undefined
    }
  }

  async function recognizeTempRoot(candidate) {
    if (canonicalRoot !== undefined && samePath(candidate, canonicalRoot)) return canonicalRoot
    const canonical = await resolveCanonicalBase()
    if (canonical !== undefined && samePath(candidate, canonical)) return canonical
    // A deleted root can still be recognized by its configured spelling; the
    // resume path restores it below.
    if (samePath(candidate, baseDirectory)) return candidate
    return undefined
  }

  async function nextSessionDirectory(root) {
    await mkdir(root, { recursive: true })
    const stamp = localFolderStamp()
    for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt += 1) {
      const candidate = join(root, attempt === 0 ? stamp : `${stamp}-${attempt + 1}`)
      try {
        await mkdir(candidate)
        return candidate
      } catch (error) {
        if (!isAlreadyExists(error)) throw error
      }
    }
    throw new Error(`temp-session: could not allocate a session folder under "${root}"`)
  }

  async function ensureWorkspace() {
    if (ensureInFlight !== undefined) return await ensureInFlight
    const operation = (async () => {
      await mkdir(baseDirectory, { recursive: true })
      const canonical = await realpath(baseDirectory)
      canonicalBase = canonical
      let workspace = await ctx.workspaceRegistry.resolveByPath(canonical)
      if (workspace === undefined) {
        workspace = await ctx.workspaceRegistry.create(canonical, WORKSPACE_TITLE)
      }
      canonicalRoot = ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
      return workspace
    })()
    ensureInFlight = operation
    try {
      return await operation
    } finally {
      if (ensureInFlight === operation) ensureInFlight = undefined
    }
  }

  async function prepareSession(agent, source) {
    const session = agent.session
    const headerCwd = session.header?.cwd
    if (typeof headerCwd !== 'string') return
    const root = await recognizeTempRoot(headerCwd)
    if (root === undefined) return

    const current = ctx.workingDirectory.get(session)
    if (samePath(current, root)) {
      // A new session in the temporary workspace has no child directory yet.
      // Sessions the workspace reuses already resolve to their child folder
      // and therefore do not enter this branch.
      if (source !== 'startup') return
      const directory = await nextSessionDirectory(root)
      session.append('workspace-root/change', { cwd: directory })
      return
    }
    if (isWithin(root, current)) {
      // A fork or side conversation intentionally branches the source
      // conversation and inherits its working folder, as a normal DSH fork
      // inherits its source project. Reused blanks arrive here as well and
      // keep the folder they were assigned earlier. Restore a folder removed
      // while its Session was closed; an empty folder is preferable to a
      // Session whose tools fail.
      await mkdir(current, { recursive: true })
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        sendJson(res, 403, { error: 'owner access required' })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      const contentType = String(req.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase()
      if (contentType !== 'application/json') {
        sendJson(res, 415, { error: 'content-type must be application/json' })
        return
      }
      if (req.headers[REQUEST_HEADER] !== '1') {
        sendJson(res, 400, { error: `missing ${REQUEST_HEADER} header` })
        return
      }
      try {
        const text = await readBody(req)
        JSON.parse(text)
      } catch (error) {
        const status = error instanceof RangeError ? 413 : 400
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) })
        return
      }
      try {
        const workspace = await ensureWorkspace()
        sendJson(res, 200, { workspaceId: String(workspace.id) })
      } catch (error) {
        ctx.logger.warn(`temp-session: could not prepare the temporary workspace: ${String(error)}`)
        sendJson(res, 500, {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    },
  }), `temp-session: POST ${ROUTE}`)

  // Running before other creation listeners gives every consumer of the new
  // Session (files, terminal, sandbox and context assembly) the child folder.
  ctx.on('agent/created', async ({ agent, source }) => {
    await prepareSession(agent, source)
  }, { prepend: true })
}
