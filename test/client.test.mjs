import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const ROUTE = '/temp-session/ensure'
const REQUEST_HEADER = 'x-dsh-temp-session'

function element(type, props, ...children) {
  return { type, props: props ?? {}, children }
}

function fakeReact() {
  return {
    Fragment: Symbol('Fragment'),
    createElement: element,
    useState(initial) {
      return [initial, () => {}]
    },
    useRef(initial) {
      return { current: initial }
    },
    useEffect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') return cleanup
      return undefined
    },
  }
}

async function loadClient() {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let definition
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
          definition = value
        },
      },
    },
    console,
    fetch,
    AbortSignal,
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.deepEqual(
    { id: definition.id },
    { id: '@local/dsh-temp-session' },
  )
  const factory = definition.factory
  const module = factory(name => {
    if (name === 'react') return fakeReact()
    throw new Error(`unexpected module request: ${name}`)
  })
  return { module, sandbox }
}

function findButton(node) {
  if (node === null || typeof node !== 'object') return undefined
  if (node.type === 'button') return node
  for (const child of node.children ?? []) {
    const found = findButton(child)
    if (found !== undefined) return found
  }
  return undefined
}

function textOf(node) {
  if (typeof node === 'string') return node
  if (node === null || typeof node !== 'object') return ''
  return (node.children ?? []).map(textOf).join('')
}

test('the Client half registers one sidebar New Session layer with both baseline dictionaries', async () => {
  const { module } = await loadClient()
  const dictionaries = []
  const registrations = []
  const ctx = {
    effect(callback) {
      return callback()
    },
    get(name) {
      if (name === 'workspaces') return {}
      if (name === 'uiWorkspace') return {}
      if (name === 'sessions') return {}
      return undefined
    },
    locale: {
      register(namespace, value) {
        dictionaries.push({ namespace, value })
        return () => {}
      },
    },
    slots: {
      inject(_key, callback) {
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  module.apply(ctx)

  assert.deepEqual(Array.from(module.inject), ['slots', 'locale', 'uiWorkspace', 'workspaces', 'sessions'])
  assert.equal(dictionaries.length, 1)
  assert.equal(dictionaries[0].namespace, 'temp-session')
  assert.equal(dictionaries[0].value.zh.action, '临时')
  assert.equal(dictionaries[0].value.en.action, 'Temp')
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].options.name, 'sidebar.session.action')
  assert.equal(registrations[0].options.id, 'temp-session')
  assert.equal(registrations[0].options.locale, 'temp-session')
})

test('the action renders the approved label and sends the authenticated ensure request before navigating', async () => {
  const { module, sandbox } = await loadClient()
  const calls = []
  let opened
  const previousWorkspaceId = 'workspace-work2'
  const workspaceId = 'workspace-temporary'
  const expansion = []
  const toasts = []
  sandbox.fetch = async (url, init) => {
    toasts.push(url)
    calls.push({ url, init })
    return {
      ok: true,
      status: 200,
      async json() {
        return { workspaceId }
      },
    }
  }
  const ctx = {
    effect(callback) {
      return callback()
    },
    get(name) {
      if (name === 'workspaces') {
        return {
          list: {
            getSnapshot() {
              return {
                phase: 'ready',
                items: [
                  { workspaceId: previousWorkspaceId, path: 'E:/work2', sessionIds: ['session-work2'] },
                  { workspaceId, path: 'C:/Users/ASUS/Documents/deepseek-harness/temp', sessionIds: [] },
                ],
              }
            },
            subscribe() {
              return () => {}
            },
          },
        }
      }
      if (name === 'sessions') {
        return {
          list: {
            getSnapshot() {
              return {
                byId: {
                  'session-work2': { id: 'session-work2', retainedBy: { mainView: 1 } },
                },
              }
            },
          },
        }
      }
      if (name === 'uiWorkspace') {
        return {
          async openWorkspace(id) {
            opened = id
          },
        }
      }
      return undefined
    },
    locale: {
      register() {
        return () => {}
      },
    },
    slots: {
      inject(_key, callback) {
        return callback()
      },
      register(options, component) {
        ctx.registered = { options, component }
        return () => {}
      },
      entriesOfSlot() {
        return [{
          store: {
            create() {
              return {
                actions: {
                  setGroupExpanded(id, expanded) {
                    expansion.push([id, expanded])
                  },
                },
              }
            },
          },
        }]
      },
    },
  }
  module.apply(ctx)

  const render = ctx.registered.component({
    children: 'core-new-session',
    wide: true,
    t(key) {
      return { action: '临时', failed: '失败', error: '临时会话创建失败，点击“临时”重试。' }[key]
    },
  })
  const button = findButton(render)
  assert.notEqual(button, undefined)
  assert.equal(button.props['aria-label'], '临时')
  assert.equal(button.props.title, undefined)
  assert.equal(textOf(button), '临时')
  assert.ok(render.children.includes('core-new-session'))
  assert.equal(render.children.some(child => child?.type === 'button'), true)

  await button.props.onClick()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, ROUTE)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.equal(calls[0].init.headers[REQUEST_HEADER], '1')
  assert.equal(calls[0].init.body, '{}')
  assert.equal(opened, workspaceId)
  assert.deepEqual(expansion, [
    [previousWorkspaceId, false],
    [workspaceId, true],
  ])
})
