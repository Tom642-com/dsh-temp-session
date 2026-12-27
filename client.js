window.__ModuleLoader__.load({
  id: '@local/dsh-temp-session',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'temp-session'

    const ROUTE = '/temp-session/ensure'
    const REQUEST_HEADER = 'x-dsh-temp-session'
    const REQUEST_TIMEOUT_MS = 20_000
    const WORKSPACE_TIMEOUT_MS = 15_000

    const STYLE = `
.dsh-temp-session-action {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-width: 64px;
  height: 38px;
  padding: 8px 14px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-button-elevated-fill);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 22px;
  white-space: nowrap;
  cursor: pointer;
  -webkit-app-region: no-drag;
}
.dsh-temp-session-action:hover:not([aria-disabled='true']) {
  background: var(--dsw-alias-button-floating-hover);
}
.dsh-temp-session-action[aria-disabled='true'] {
  cursor: default;
  opacity: 0.55;
}
.dsh-temp-session-action[data-state='failed'] {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, var(--dsw-alias-border-l3));
  color: var(--dsw-alias-state-error-primary);
}
.dsh-temp-session-label {
  display: inline;
}
.dsh-temp-session-icon {
  display: none;
  width: 16px;
  height: 16px;
  flex: none;
}
.dsh-temp-session-action[data-wide='false'] {
  width: 36px;
  min-width: 36px;
  height: 36px;
  padding: 0;
  border-color: transparent;
  background: transparent;
}
.dsh-temp-session-action[data-wide='false'] .dsh-temp-session-label {
  display: none;
}
.dsh-temp-session-action[data-wide='false'] .dsh-temp-session-icon {
  display: block;
}
.dsh-temp-session-action[data-wide='false']:hover:not([aria-disabled='true']) {
  background-color: var(--dsw-alias-interactive-bg-hover);
}
.dsh-temp-session-action[data-wide='false'][data-state='failed'] {
  border-color: transparent;
}
[data-windows-titlebar] .dsh-temp-session-action[data-wide='false'] {
  display: none;
}
.dsh-temp-session-status {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
`

    const COPY = {
      zh: {
        action: '临时',
        failed: '失败',
        error: '临时会话创建失败，点击“临时”重试。',
      },
      en: {
        action: 'Temp',
        failed: 'Failed',
        error: 'Could not create the temporary session. Select Temp to retry.',
      },
    }

    async function ensureWorkspace() {
      const signal = typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        : undefined
      const response = await fetch(ROUTE, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          [REQUEST_HEADER]: '1',
        },
        body: '{}',
        signal,
      })
      if (!response.ok) {
        let message = `HTTP ${String(response.status)}`
        try {
          const body = await response.json()
          if (body !== null && typeof body === 'object' && typeof body.error === 'string') message = body.error
        } catch (_error) {
          // The status code still identifies the failed request.
        }
        throw new Error(message)
      }
      const value = await response.json()
      if (value === null || typeof value !== 'object' || typeof value.workspaceId !== 'string' || value.workspaceId === '') {
        throw new Error('invalid temporary workspace response')
      }
      return value.workspaceId
    }

    function waitForWorkspace(workspaces, workspaceId) {
      return new Promise((resolvePromise, rejectPromise) => {
        const source = workspaces.list
        const present = () => {
          const snapshot = source.getSnapshot()
          return snapshot.phase === 'ready'
            && snapshot.items.some(item => item.workspaceId === workspaceId)
        }
        if (present()) {
          resolvePromise()
          return
        }
        let settled = false
        let unsubscribe = () => {}
        let timer
        const finish = (error) => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          unsubscribe()
          if (error === undefined) resolvePromise()
          else rejectPromise(error)
        }
        timer = setTimeout(() => {
          finish(new Error('the temporary workspace did not appear in the workspace list'))
        }, WORKSPACE_TIMEOUT_MS)
        unsubscribe = source.subscribe(() => {
          if (present()) finish(undefined)
        })
        if (settled) unsubscribe()
        else if (present()) finish(undefined)
      })
    }

    function normalizePath(value) {
      return value.replace(/\\/g, '/').replace(/\/+$/, '')
    }

    function pathContains(parent, candidate) {
      const normalizedParent = normalizePath(parent)
      const normalizedCandidate = normalizePath(candidate)
      if (normalizedParent === '' || normalizedParent === normalizedCandidate) return false
      const windowsPath = /^[A-Za-z]:\//.test(normalizedParent)
      const comparableParent = windowsPath ? normalizedParent.toLowerCase() : normalizedParent
      const comparableCandidate = windowsPath ? normalizedCandidate.toLowerCase() : normalizedCandidate
      return comparableCandidate.startsWith(`${comparableParent}/`)
    }

    function workspaceActions(ctx) {
      try {
        const entry = ctx.slots.entriesOfSlot('sidebar.workspaces')[0]
        const handle = entry?.store
        if (handle === undefined || typeof handle.create !== 'function') return undefined
        const actions = handle.create()?.actions
        return actions !== undefined && typeof actions.setGroupExpanded === 'function'
          ? actions
          : undefined
      } catch (error) {
        console.warn('temp-session: workspace sidebar state is unavailable:', error)
        return undefined
      }
    }

    function currentWorkspaceId(sessions, workspaces) {
      const sessionsState = sessions?.list?.getSnapshot?.()
      const workspacesState = workspaces.list.getSnapshot()
      if (sessionsState === undefined || workspacesState.phase !== 'ready') return undefined
      const current = Object.values(sessionsState.byId)
        .find(row => (row.retainedBy?.mainView ?? 0) > 0)
      if (current === undefined) return undefined
      return workspacesState.items
        .find(workspace => workspace.sessionIds.includes(current.id))?.workspaceId
    }

    function syncSidebar(sessions, workspaces, ctx, previousWorkspaceId, workspaceId) {
      const actions = workspaceActions(ctx)
      if (actions === undefined) return
      const state = workspaces.list.getSnapshot()
      const previous = state.items.find(item => item.workspaceId === previousWorkspaceId)
      const target = state.items.find(item => item.workspaceId === workspaceId)
      const previousContainsTarget = previous !== undefined && target !== undefined
        && pathContains(previous.path, target.path)

      if (previousWorkspaceId !== undefined
        && previousWorkspaceId !== workspaceId
        && !previousContainsTarget) {
        actions.setGroupExpanded(previousWorkspaceId, false)
      }

      if (target !== undefined) {
        const ancestors = state.items
          .filter(item => item.workspaceId !== target.workspaceId && pathContains(item.path, target.path))
          .sort((left, right) => normalizePath(left.path).length - normalizePath(right.path).length)
        for (const ancestor of ancestors) actions.setGroupExpanded(ancestor.workspaceId, true)
      }
      actions.setGroupExpanded(workspaceId, true)
    }

    function createAction(ctx) {
      const workspaces = ctx.get('workspaces')
      const sessions = ctx.get('sessions')
      const uiWorkspace = ctx.get('uiWorkspace')

      return function TemporarySessionAction({ children, wide, t }) {
        const [phase, setPhase] = React.useState('idle')
        const running = React.useRef(false)
        const mounted = React.useRef(true)
        React.useEffect(() => {
          mounted.current = true
          return () => {
            mounted.current = false
          }
        }, [])

        const open = async () => {
          if (running.current) return
          running.current = true
          setPhase('busy')
          try {
            const previousWorkspaceId = currentWorkspaceId(sessions, workspaces)
            const workspaceId = await ensureWorkspace()
            await waitForWorkspace(workspaces, workspaceId)
            await uiWorkspace.openWorkspace(workspaceId)
            syncSidebar(sessions, workspaces, ctx, previousWorkspaceId, workspaceId)
            if (mounted.current) setPhase('idle')
          } catch (error) {
            console.error('temp-session: could not open a temporary session:', error)
            if (mounted.current) setPhase('failed')
          } finally {
            running.current = false
          }
        }

        const label = phase === 'failed' ? t('failed') : t('action')
        const button = h('button', {
          type: 'button',
          className: 'dsh-temp-session-action',
          'data-wide': wide ? 'true' : 'false',
          'data-state': phase,
          'aria-label': label,
          'aria-busy': phase === 'busy' ? 'true' : undefined,
          'aria-disabled': phase === 'busy' ? 'true' : undefined,
          onClick: open,
        },
        h('span', { className: 'dsh-temp-session-label' }, label),
        h('svg', {
          className: 'dsh-temp-session-icon',
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M3.5 2.5h9M3.5 13.5h9M4.5 2.5c0 2.7 3.5 3.5 3.5 5.5s-3.5 2.8-3.5 5.5M11.5 2.5c0 2.7-3.5 3.5-3.5 5.5s3.5 2.8 3.5 5.5' }),
        ),
        )

        return h(
          React.Fragment,
          null,
          children,
          button,
          h('span', {
            className: 'dsh-temp-session-status',
            role: 'status',
          }, phase === 'failed' ? t('error') : ''),
          h('style', null, STYLE),
        )
      }
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace', 'workspaces', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, COPY), 'temp-session: dictionaries')
        const action = createAction(ctx)
        ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
          name: 'sidebar.session.action',
          id: 'temp-session',
          order: 100,
          locale: NS,
        }, action))
      },
    }
  },
})
