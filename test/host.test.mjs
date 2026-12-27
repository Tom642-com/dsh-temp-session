import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const ROUTE = '/temp-session/ensure'
const REQUEST_HEADER = 'x-dsh-temp-session'

function request({ method = 'POST', headers = {}, body = '{}' } = {}) {
  return {
    method,
    headers: {
      'content-type': 'application/json',
      [REQUEST_HEADER]: '1',
      ...headers,
    },
    async *[Symbol.asyncIterator]() {
      if (body !== '') yield Buffer.from(body)
    },
  }
}

function response() {
  return {
    headers: {},
    headersSent: false,
    statusCode: 0,
    body: '',
    setHeader(name, value) {
      this.headers[name] = value
    },
    end(value) {
      this.body = value
      this.headersSent = true
    },
  }
}

async function harness(baseDirectory) {
  const routes = new Map()
  const listeners = new Map()
  const workspaces = new Map()
  const environments = new Map()
  let sequence = 0
  const ctx = {
    logger: { warn() {} },
    effect(callback) {
      return callback()
    },
    on(event, listener, options) {
      listeners.set(event, { listener, options })
      return () => listeners.delete(event)
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    workspaceRegistry: {
      environments: {
        mainDirectory(environmentId) {
          const path = environments.get(environmentId)
          if (path === undefined) throw new Error(`unknown environment: ${String(environmentId)}`)
          return path
        },
      },
      async resolveByPath(path) {
        return [...workspaces.values()].find(workspace =>
          environments.get(workspace.defaultEnvironmentId) === path)
      },
      async create(path, title) {
        const existing = [...workspaces.values()].find(workspace =>
          environments.get(workspace.defaultEnvironmentId) === path)
        if (existing !== undefined) return existing
        sequence += 1
        const environmentId = `environment-${sequence}`
        const workspace = {
          id: `workspace-${sequence}`,
          defaultEnvironmentId: environmentId,
          title: title ?? path,
        }
        workspaces.set(workspace.id, workspace)
        environments.set(environmentId, path)
        return workspace
      },
    },
    workingDirectory: {
      get(session) {
        return session._workingDirectory
      },
    },
  }
  apply(ctx, { baseDirectory })
  return {
    route: routes.get(ROUTE),
    listeners,
    workspaces,
    environmentPath: workspace => environments.get(workspace.defaultEnvironmentId),
  }
}

async function ensure(route, peer = { principal: { kind: 'owner' } }, req = request()) {
  const res = response()
  await route.handler(req, res, peer)
  return { status: res.statusCode, body: JSON.parse(res.body) }
}

function agentFor(root) {
  const events = []
  const session = {
    header: { cwd: root },
    _workingDirectory: root,
    events,
    append(type, data) {
      events.push({ type, data })
      if (type === 'workspace-root/change') this._workingDirectory = data.cwd
      return { type, data }
    },
  }
  return { session }
}

async function created(listeners, agent, source = 'startup') {
  const entry = listeners.get('agent/created')
  assert.equal(entry.options?.prepend, true)
  await entry.listener({ agent, source })
  return agent
}

async function directoryExists(path) {
  return (await stat(path)).isDirectory()
}

test('the owner route creates and reuses one fixed temporary workspace', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-temp-session-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const baseDirectory = join(root, 'nested', 'temp')
  const h = await harness(baseDirectory)

  const first = await ensure(h.route)
  const second = await ensure(h.route)

  assert.equal(first.status, 200)
  assert.equal(first.body.workspaceId, second.body.workspaceId)
  assert.equal(h.workspaces.size, 1)
  assert.equal([...h.workspaces.values()][0].title, '临时会话')
  assert.equal(await directoryExists(baseDirectory), true)
})

test('the route rejects non-owner requests, wrong methods, missing headers and invalid bodies', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-temp-session-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const h = await harness(join(root, 'temp'))

  assert.equal((await ensure(h.route, { principal: { kind: 'guest' } })).status, 403)
  assert.equal((await ensure(h.route, undefined, request({ method: 'GET' }))).status, 405)
  assert.equal((await ensure(
    h.route,
    undefined,
    request({ headers: { 'content-type': 'text/plain' } }),
  )).status, 415)
  assert.equal((await ensure(
    h.route,
    undefined,
    request({ headers: { [REQUEST_HEADER]: '0' } }),
  )).status, 400)
  assert.equal((await ensure(h.route, undefined, request({ body: 'not-json' }))).status, 400)
})

test('a new session in the temporary workspace gets its own working folder', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-temp-session-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const h = await harness(join(root, 'temp'))
  const workspace = await ensure(h.route)
  const workspaceRoot = h.environmentPath([...h.workspaces.values()][0])
  const agent = agentFor(workspaceRoot)

  await created(h.listeners, agent)

  assert.notEqual(agent.session._workingDirectory, workspaceRoot)
  assert.equal(agent.session.events.length, 1)
  assert.deepEqual(agent.session.events[0], {
    type: 'workspace-root/change',
    data: { cwd: agent.session._workingDirectory },
  })
  assert.match(agent.session._workingDirectory, /[\\/]temp[\\/]\d{4}-\d{2}-\d{2}-\d{6}$/)
  assert.equal(await directoryExists(agent.session._workingDirectory), true)
  assert.equal(workspace.status, 200)
})

test('concurrent new sessions receive distinct folders', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-temp-session-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const h = await harness(join(root, 'temp'))
  await ensure(h.route)
  const workspaceRoot = h.environmentPath([...h.workspaces.values()][0])
  const first = agentFor(workspaceRoot)
  const second = agentFor(workspaceRoot)

  await Promise.all([
    created(h.listeners, first),
    created(h.listeners, second),
  ])

  assert.notEqual(first.session._workingDirectory, second.session._workingDirectory)
  assert.equal(await directoryExists(first.session._workingDirectory), true)
  assert.equal(await directoryExists(second.session._workingDirectory), true)
})

test('resuming an assigned session recreates its removed folder without moving it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-temp-session-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const h = await harness(join(root, 'temp'))
  await ensure(h.route)
  const workspaceRoot = h.environmentPath([...h.workspaces.values()][0])
  const agent = agentFor(workspaceRoot)
  await created(h.listeners, agent)
  const folder = agent.session._workingDirectory
  assert.equal(await directoryExists(folder), true)
  await rm(folder, { recursive: true, force: true })

  await created(h.listeners, agent, 'resume')

  assert.equal(agent.session._workingDirectory, folder)
  assert.equal(agent.session.events.length, 1)
  assert.equal(await directoryExists(folder), true)
})

test('a resumed session that was never assigned is not moved', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-temp-session-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const h = await harness(join(root, 'temp'))
  await ensure(h.route)
  const workspaceRoot = h.environmentPath([...h.workspaces.values()][0])
  const agent = agentFor(workspaceRoot)

  await created(h.listeners, agent, 'resume')

  assert.equal(agent.session._workingDirectory, workspaceRoot)
  assert.equal(agent.session.events.length, 0)
})

test('a fork that inherits a temporary folder keeps that folder instead of receiving a new one', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-temp-session-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const h = await harness(join(root, 'temp'))
  await ensure(h.route)
  const workspaceRoot = h.environmentPath([...h.workspaces.values()][0])
  const source = agentFor(workspaceRoot)
  await created(h.listeners, source)
  const folder = source.session._workingDirectory

  const fork = agentFor(workspaceRoot)
  fork.session._workingDirectory = folder
  await created(h.listeners, fork, 'startup')

  assert.equal(fork.session._workingDirectory, folder)
  assert.equal(fork.session.events.length, 0)
  assert.equal(await directoryExists(folder), true)
})

test('sessions outside the temporary workspace are untouched', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-temp-session-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const h = await harness(join(root, 'temp'))
  const otherRoot = join(root, 'project')
  const agent = agentFor(otherRoot)

  await created(h.listeners, agent)

  assert.equal(agent.session._workingDirectory, otherRoot)
  assert.equal(agent.session.events.length, 0)
})

test('a relative configured base directory fails at plugin activation', () => {
  assert.throws(
    () => apply({}, { baseDirectory: 'relative\\temp' }),
    /baseDirectory must be an absolute path/,
  )
})
