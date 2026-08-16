// dsh-per-turn-stats — Client half (web2 bundle).
// Registered via window.__ModuleLoader__.load; the factory materializes the
// cordis plugin object { apply, inject }. Renders a per-turn token usage line
// under each assistant message by mounting into the
// conversation.chat.assistant-actions slot and fetching usage from the host
// HTTP route keyed by the messageId prop.
window.__ModuleLoader__.load({
  id: 'dsh-per-turn-stats',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')

    // ---- per-turn stats line component ----
    function StatsLine({ messageId }) {
      if (!messageId) return null
      const [line, setLine] = React.useState(null)
      const [done, setDone] = React.useState(false)

      React.useEffect(() => {
        let cancelled = false
        fetch('/api/per-turn-stats/message/' + encodeURIComponent(messageId))
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (cancelled) return
            if (data && data.line) setLine(data.line)
            setDone(true)
          })
          .catch(() => { if (!cancelled) setDone(true) })
        return () => { cancelled = true }
      }, [messageId])

      if (!line) return null

      return React.createElement(
        'div',
        {
          className: 'per-turn-stats',
          style: {
            fontSize: '11px',
            color: 'var(--text-3, #888)',
            marginTop: '2px',
            userSelect: 'none',
            letterSpacing: '0.02em',
            lineHeight: 1.4,
          },
          'data-per-turn-stats': messageId,
        },
        line,
      )
    }

    // ---- cordis plugin ----
    const name = 'dsh-per-turn-stats'
    const inject = ['slots']

    function apply(ctx, config = {}) {
      const enabled = config && typeof config.enabled === 'boolean' ? config.enabled : true
      if (enabled === false) return

      const slots = ctx.get('slots')
      if (!slots || typeof slots.inject !== 'function') return

      const disposer = slots.inject('conversation.chat.assistant-actions', () => {
        return slots.register(
          {
            name: 'conversation.chat.assistant-actions',
            id: 'per-turn-stats',
            order: 99,
            inject: () => ({}),
          },
          StatsLine,
        )
      })

      return () => {
        try { disposer() } catch (_) {}
      }
    }

    exports.name = name
    exports.inject = inject
    exports.apply = apply
    return module.exports
  },
})
