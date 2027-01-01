/**
 * dsh-context-handover — 轻量界面（输入框下方）。
 *
 * 只显示当前会话的用量状态和用户按钮；所有操作都调用 Host 已有的 /handover
 * 命令，不绕过确认、不影响模型工具权限。样式只用宿主主题变量，界面文案走 locale。
 */
window.__ModuleLoader__.load({
  id: 'dsh-context-handover',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'contextHandover'
    const DEFAULT_LIMITS = Object.freeze({ yellow: 43, preheat: 52, handover: 57, urgent: 65 })
    const MIN_PERCENT = 5
    const MAX_URGENT = 68
    const SETTINGS_PATH = '/api/context-handover/settings'
    const LIMIT_FIELDS = Object.freeze(['yellow', 'preheat', 'handover', 'urgent'])

    const zh = {
      trigger: '上下文续接 · {percent}% · {state}',
      'trigger.aria': '打开上下文续接面板，上下文已用 {percent}%，{state}',
      'panel.title': '上下文续接',
      'panel.desc': '聊得太长时，可以换一个新会话接着做；旧聊天不会删。',
      'panel.usage': '上下文已用 {percent}%',
      'panel.line': '交接线 {line}%',
      'state.0': '还早',
      'state.1': '可以开始想收尾',
      'state.2': '做完手头这一步，找机会交接',
      'state.3': '到交接线了，可以现在交接',
      'state.4': '快满了，尽快交接',
      'action.confirm': '现在交接',
      'action.defer': '先别催',
      'action.resume': '恢复提醒',
      'action.cancel': '取消草稿',
      'action.help': '怎么用？',
      'action.hideHelp': '收起说明',
      'action.settings': '调整提醒数值',
      'action.hideSettings': '收起数值设置',
      'action.clean': '清理旧卡…',
      'action.close': '关闭',
      'action.working': '处理中…',
      'help.title': '怎么用？',
      'help.what': '当前聊天越长，上下文用得越多。快到交接线时，可以让阿拾按模板写好交接卡，再换一个新会话接着做。',
      'help.confirm': '「现在交接」会确认并换到新会话（会先检查有没有没做完的后台任务）；换好后到左侧点开新会话继续。',
      'help.defer': '「先别催」只暂停这个会话的提醒，不换会话；想恢复时点「恢复提醒」。',
      'help.cancel': '「取消草稿」只取消还没开始的交接卡；已经交付的卡不能取消，旧聊天也不会删。',
      'help.commands': '这些按钮和输入 /handover confirm、defer、resume、cancel、clean 是一回事，命令仍然保留。',
      'clean.title': '清理旧交接记录',
      'clean.hint': '会删掉本工作区 .dsh-handover 里的旧交接卡和 state.json；自定义提醒数值恢复默认、已暂停的提醒也会恢复。还没完成或取消的交接不能清理。',
      'clean.confirm': '确认清理',
      'clean.cancel': '算了',
      'result.failed': '没有拿到结果，请看一下聊天里的命令结果。',
      'settings.title': '调整提醒数值',
      'settings.custom': '已自定义',
      'settings.yellow': '开始想收尾',
      'settings.preheat': '开始准备',
      'settings.handover': '可以交接',
      'settings.urgent': '快满了',
      'settings.percent': '{label} %',
      'settings.hint': '四个数要从小到大、都是整数，范围 5–68；红灯别超过 68%（留在自动压缩线之前）。只改当前工作区的提醒，不动交接卡。',
      'settings.save': '保存数值',
      'settings.reset': '恢复默认',
      'settings.cancel': '取消',
      'settings.saving': '保存中…',
      'settings.invalid': '四个数要从低到高、都是整数，范围 5–68。红灯别超过 68%。',
      'settings.saved': '已保存。本工作区后面的提醒会用新数值。',
      'settings.resetDone': '已恢复默认数值。',
      'settings.loadFailed': '没读到当前数值，先显示默认值；保存前请确认。',
      'settings.saveFailed': '没有保存成功：{message}',
      'autojump.label': '交接成功后自动跳到新会话',
      'autojump.hint': '默认关。只在新会话建好、第一句已投好后跳过去；失败不跳。',
      'autojump.failed': '自动跳窗设置没有保存成功：{message}',
    }
    const en = {
      trigger: 'Context handover · {percent}% · {state}',
      'trigger.aria': 'Open the context handover panel. Context is {percent}% used; {state}',
      'panel.title': 'Context handover',
      'panel.desc': 'When a chat gets long, continue in a fresh session. The old chat stays here.',
      'panel.usage': 'Context used: {percent}%',
      'panel.line': 'Handover line: {line}%',
      'state.0': 'plenty of room',
      'state.1': 'good time to plan',
      'state.2': 'wrap up when convenient',
      'state.3': 'ready for handover',
      'state.4': 'almost full',
      'action.confirm': 'Hand over now',
      'action.defer': 'Pause reminders',
      'action.resume': 'Resume reminders',
      'action.cancel': 'Cancel draft',
      'action.help': 'How it works',
      'action.hideHelp': 'Hide help',
      'action.settings': 'Adjust reminder levels',
      'action.hideSettings': 'Hide level settings',
      'action.clean': 'Clean up old cards…',
      'action.close': 'Close',
      'action.working': 'Working…',
      'help.title': 'How it works',
      'help.what': 'A longer chat uses more context. Near the handover line, let the agent write a handover card, then start a fresh session to continue.',
      'help.confirm': '“Hand over now” confirms and opens the successor session after checking for unfinished background work. Open it from the sidebar.',
      'help.defer': '“Pause reminders” only silences reminders in this session. Use “Resume reminders” when you want them back.',
      'help.cancel': '“Cancel draft” only cancels a handover that has not started. Delivered handovers cannot be cancelled, and old chats are never deleted.',
      'help.commands': 'These buttons run the same /handover confirm, defer, resume, cancel and clean commands; typed commands still work.',
      'clean.title': 'Clean up old handover records',
      'clean.hint': 'This deletes the old handover cards and state.json in this workspace’s .dsh-handover folder. Custom reminder levels go back to defaults, and paused reminders are resumed. Handovers still in progress cannot be cleaned.',
      'clean.confirm': 'Clean up',
      'clean.cancel': 'Not now',
      'result.failed': 'No result was returned. Check the command result in the chat.',
      'settings.title': 'Adjust reminder levels',
      'settings.custom': 'Custom',
      'settings.yellow': 'Start thinking about wrapping up',
      'settings.preheat': 'Start preparing',
      'settings.handover': 'Ready to hand over',
      'settings.urgent': 'Almost full',
      'settings.percent': '{label} %',
      'settings.hint': 'Use four whole percentages in ascending order, from 5 to 68. Keep the red level at or below 68% so it stays before automatic compaction. Applies only to reminders in this workspace; handover cards are untouched.',
      'settings.save': 'Save levels',
      'settings.reset': 'Restore defaults',
      'settings.cancel': 'Cancel',
      'settings.saving': 'Saving…',
      'settings.invalid': 'Use four whole percentages in ascending order, from 5 to 68; the red level must not exceed 68%.',
      'settings.saved': 'Saved. Later reminders in this workspace use the new levels.',
      'settings.resetDone': 'Restored the default levels.',
      'settings.loadFailed': 'Could not read the current levels; showing defaults. Check them before saving.',
      'settings.saveFailed': 'Could not save: {message}',
      'autojump.label': 'Open the new session automatically after handover',
      'autojump.hint': 'Off by default. Jumps only after the new session exists and the first prompt was delivered; a failed handover does not jump.',
      'autojump.failed': 'Could not save the auto-open setting: {message}',
    }

    const css = `
      .dsh-ch-root { display: inline-flex; flex: none; min-width: 0; }
      .dsh-ch-trigger {
        display: inline-flex; align-items: center; gap: 6px; flex: none;
        max-width: 100%; padding: 1px 8px; border: none; border-radius: var(--dsw-radius-sm);
        background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit;
        font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
        font-variant-numeric: tabular-nums; line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
        white-space: nowrap; cursor: pointer;
      }
      .dsh-ch-trigger:hover, .dsh-ch-trigger[aria-expanded="true"] {
        background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary);
      }
      .dsh-ch-dot { width: 6px; height: 6px; flex: none; border-radius: 999px; background: currentColor; }
      .dsh-ch-warn { color: var(--dsw-alias-state-warn-primary); }
      .dsh-ch-accent { color: var(--dsw-alias-brand-primary); }
      .dsh-ch-danger { color: var(--dsw-alias-state-error-primary); }
      .dsh-ch-chev { opacity: .6; font-size: 10px; }
      .dsh-ch-panel {
        position: fixed; z-index: 1200; box-sizing: border-box;
        width: min(390px, calc(100vw - 24px));
        max-width: calc(100vw - 24px);
        max-height: calc(100dvh - 12px - max(12px, var(--dsh-frame-overlay-top, 12px)));
        padding: 12px; border: .5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-bg-overlay);
        box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0, 0, 0, .16));
        color: var(--dsw-alias-label-secondary); font: inherit;
        font-size: 12px; line-height: 20px; overflow: auto; cursor: default;
        position-area: top span-right; align-self: end; justify-self: start;
        margin: max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 8px 0;
        height: fit-content; min-height: 0;
        position-try-fallbacks: --dsh-ch-window, flip-block, --dsh-ch-window flip-block, --dsh-ch-tall, --dsh-ch-viewport;
      }
      @position-try --dsh-ch-window {
        position-area: top span-all;
        margin: max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 8px;
        align-self: safe end; justify-self: safe end;
      }
      @position-try --dsh-ch-tall {
        position-area: span-all span-right;
        margin: max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 12px 0;
        align-self: safe start; justify-self: safe start;
      }
      @position-try --dsh-ch-viewport {
        position-area: span-all;
        margin: max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 12px;
        align-self: safe start; justify-self: safe end;
      }
      .dsh-ch-head { display: flex; align-items: flex-start; gap: 10px; }
      .dsh-ch-heading { flex: 1; min-width: 0; }
      .dsh-ch-title { color: var(--dsw-alias-label-primary); font-size: 14px; font-weight: 500; line-height: 22px; }
      .dsh-ch-desc { margin-top: 2px; color: var(--dsw-alias-label-secondary); }
      .dsh-ch-close {
        flex: none; width: 24px; height: 24px; padding: 0; border: none; border-radius: 999px;
        background: transparent; color: var(--dsw-alias-label-tertiary); font-size: 18px; line-height: 24px; cursor: pointer;
      }
      .dsh-ch-close:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsh-ch-meter { margin-top: 10px; }
      .dsh-ch-meter-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
      .dsh-ch-usage { color: var(--dsw-alias-label-primary); font-weight: 500; font-variant-numeric: tabular-nums; }
      .dsh-ch-line, .dsh-ch-state { color: var(--dsw-alias-label-tertiary); }
      .dsh-ch-track { height: 4px; margin: 7px 0 5px; border-radius: 999px; background: var(--dsw-alias-border-l1); overflow: hidden; }
      .dsh-ch-fill { height: 100%; border-radius: inherit; background: var(--dsw-alias-label-tertiary); }
      .dsh-ch-fill.dsh-ch-warn { background: var(--dsw-alias-state-warn-primary); }
      .dsh-ch-fill.dsh-ch-accent { background: var(--dsw-alias-brand-primary); }
      .dsh-ch-fill.dsh-ch-danger { background: var(--dsw-alias-state-error-primary); }
      .dsh-ch-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
      .dsh-ch-btn {
        padding: 3px 10px; border: .5px solid var(--dsw-alias-border-l2); border-radius: 999px;
        background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px;
        line-height: 20px; cursor: pointer; white-space: nowrap;
      }
      .dsh-ch-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dsh-ch-btn:disabled { opacity: .45; cursor: default; }
      .dsh-ch-btn.dsh-ch-primary { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); font-weight: 500; }
      .dsh-ch-btn.dsh-ch-primary:hover:not(:disabled) { color: var(--dsw-alias-brand-primary); }
      .dsh-ch-result { margin-top: 10px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 150px; overflow: auto; }
      .dsh-ch-result.dsh-ch-error { color: var(--dsw-alias-state-error-primary); }
      .dsh-ch-help-toggle {
        margin-top: 8px; padding: 0; border: none; background: transparent; color: var(--dsw-alias-label-tertiary);
        font: inherit; font-size: 12px; line-height: 20px; cursor: pointer; text-decoration: underline; text-underline-offset: 2px;
      }
      .dsh-ch-help-toggle:hover { color: var(--dsw-alias-label-secondary); }
      .dsh-ch-links { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; }
      .dsh-ch-links .dsh-ch-help-toggle { margin-top: 0; }
      .dsh-ch-help { margin-top: 8px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2); }
      .dsh-ch-help-title { color: var(--dsw-alias-label-primary); font-weight: 500; margin-bottom: 4px; }
      .dsh-ch-help p { margin: 4px 0 0; }
      .dsh-ch-badge { margin-left: 6px; padding: 1px 6px; border-radius: 999px; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-tertiary); font-size: 11px; font-weight: 400; vertical-align: 1px; }
      .dsh-ch-settings { margin-top: 8px; padding: 10px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2); }
      .dsh-ch-settings-title { color: var(--dsw-alias-label-primary); font-weight: 500; margin-bottom: 8px; }
      .dsh-ch-settings-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .dsh-ch-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
      .dsh-ch-field-label { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 16px; }
      .dsh-ch-input-row { display: flex; align-items: center; gap: 4px; color: var(--dsw-alias-label-tertiary); }
      .dsh-ch-input {
        box-sizing: border-box; width: 68px; padding: 4px 6px; border: .5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-overlay);
        color: var(--dsw-alias-label-primary); font: inherit; font-variant-numeric: tabular-nums; line-height: 18px;
      }
      .dsh-ch-settings-hint { margin-top: 8px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 17px; }
      .dsh-ch-settings-msg { margin-top: 8px; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-overlay); }
      .dsh-ch-settings-msg.dsh-ch-error { color: var(--dsw-alias-state-error-primary); }
      .dsh-ch-clean { margin-top: 8px; padding: 10px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2); }
      .dsh-ch-clean-title { color: var(--dsw-alias-label-primary); font-weight: 500; }
      .dsh-ch-clean-hint { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); }
      .dsh-ch-autojump { display: flex; align-items: flex-start; gap: 6px; margin-top: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; cursor: pointer; }
      .dsh-ch-autojump input { margin: 2px 0 0; }
    `

    function occupancy(pressure) {
      const used = pressure?.projectedTokens ?? pressure?.pressureTokens
      if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null
      if (typeof pressure?.contextWindow !== 'number' || !Number.isFinite(pressure.contextWindow) || pressure.contextWindow <= 0) return null
      return {
        percent: Math.min(100, Math.max(0, Math.round(used / pressure.contextWindow * 100))),
        used,
        window: pressure.contextWindow,
      }
    }

    function bandOf(percent, limits) {
      if (percent >= limits.urgent) return 4
      if (percent >= limits.handover) return 3
      if (percent >= limits.preheat) return 2
      if (percent >= limits.yellow) return 1
      return 0
    }

    function toneOf(band) {
      if (band >= 4) return 'dsh-ch-danger'
      if (band === 3) return 'dsh-ch-accent'
      if (band >= 1) return 'dsh-ch-warn'
      return ''
    }

    function validLimits(limits) {
      if (limits === null || typeof limits !== 'object') return false
      const values = LIMIT_FIELDS.map(key => limits[key])
      if (!values.every(value => Number.isInteger(value) && value >= MIN_PERCENT && value <= MAX_URGENT)) return false
      return values[0] < values[1] && values[1] < values[2] && values[2] < values[3]
    }

    function draftLimits(draft) {
      const values = {}
      for (const key of LIMIT_FIELDS) {
        const raw = typeof draft[key] === 'string' ? draft[key].trim() : draft[key]
        if (raw === '' || !/^\d+$/.test(String(raw))) return null
        values[key] = Number(raw)
      }
      return validLimits(values) ? values : null
    }

    function limitsToDraft(limits) {
      return Object.fromEntries(LIMIT_FIELDS.map(key => [key, String(limits[key])]))
    }

    async function fetchHostSettings(sessionId, signal) {
      const response = await fetch(`${SETTINGS_PATH}?sessionId=${encodeURIComponent(sessionId)}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || data?.ok !== true || !validLimits(data.thresholds)) {
        throw new Error(data?.error || `HTTP ${response.status}`)
      }
      return data
    }

    async function saveHostSettings(sessionId, body) {
      const response = await fetch(`${SETTINGS_PATH}?sessionId=${encodeURIComponent(sessionId)}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || data?.ok !== true || !validLimits(data.thresholds)) {
        throw new Error(data?.error || `HTTP ${response.status}`)
      }
      return data
    }

    function confirmNewSessionId(text) {
      if (typeof text !== 'string' || !text.includes('新会话已开') || !text.includes('第一句已投')) return null
      const match = text.match(/（(session-[0-9a-fA-F-]+)/)
      return match ? match[1] : null
    }

    function HandoverDock({ sessionId, useProjection, useDocumentPortal, t, runHandoverCommand, openSession }) {
      const pressure = useProjection('contextPressure')
      const info = occupancy(pressure)
      const [open, setOpen] = React.useState(false)
      const [helpOpen, setHelpOpen] = React.useState(false)
      const [pending, setPending] = React.useState(null)
      const [result, setResult] = React.useState(null)
      const [limits, setLimits] = React.useState(DEFAULT_LIMITS)
      const [customLimits, setCustomLimits] = React.useState(false)
      const [settingsOpen, setSettingsOpen] = React.useState(false)
      const [settingsDraft, setSettingsDraft] = React.useState(limitsToDraft(DEFAULT_LIMITS))
      const [settingsBusy, setSettingsBusy] = React.useState(false)
      const [settingsMessage, setSettingsMessage] = React.useState(null)
      const [settingsLoadFailed, setSettingsLoadFailed] = React.useState(false)
      const [cleanOpen, setCleanOpen] = React.useState(false)
      const [autoJump, setAutoJump] = React.useState(false)
      const [autoJumpBusy, setAutoJumpBusy] = React.useState(false)
      const [autoJumpMessage, setAutoJumpMessage] = React.useState(null)
      const pendingRef = React.useRef(null)
      const aliveRef = React.useRef(true)
      const rootRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const rawId = React.useId()
      const anchorName = `--dsh-handover-${rawId.replace(/[^\\w-]/g, '')}`
      const Portal = useDocumentPortal()

      React.useEffect(() => {
        aliveRef.current = true
        return () => { aliveRef.current = false }
      }, [])
      React.useEffect(() => {
        setOpen(false)
        setHelpOpen(false)
        setResult(null)
        setSettingsOpen(false)
        setSettingsMessage(null)
        setCleanOpen(false)
        setAutoJump(false)
        setAutoJumpBusy(false)
        setAutoJumpMessage(null)
        setLimits(DEFAULT_LIMITS)
        setCustomLimits(false)
        setSettingsDraft(limitsToDraft(DEFAULT_LIMITS))
        setSettingsLoadFailed(false)
        const controller = new AbortController()
        fetchHostSettings(sessionId, controller.signal).then((data) => {
          if (controller.signal.aborted) return
          setLimits(data.thresholds)
          setCustomLimits(data.custom === true)
          setAutoJump(data.autoJump === true)
          setSettingsDraft(limitsToDraft(data.thresholds))
        }).catch(() => {
          if (!controller.signal.aborted) setSettingsLoadFailed(true)
        })
        return () => { controller.abort() }
      }, [sessionId])

      const openNow = Boolean(open && info !== null)
      React.useEffect(() => {
        if (!openNow) return
        const onPointerDown = (event) => {
          const target = event.target
          if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [openNow])

      if (info === null) return null
      const band = bandOf(info.percent, limits)
      const tone = toneOf(band)
      const stateText = t(`state.${band}`)
      const runAction = async (key, line) => {
        if (pendingRef.current !== null) return
        pendingRef.current = key
        setPending(key)
        setResult(null)
        const response = await runHandoverCommand(line)
        pendingRef.current = null
        if (!aliveRef.current) return
        setPending(null)
        setResult({
          kind: response?.kind === 'error' ? 'error' : 'success',
          text: response?.text || t('result.failed'),
        })
        if (key === 'confirm' && response?.kind !== 'error' && autoJump && typeof openSession === 'function') {
          const target = confirmNewSessionId(response?.text)
          if (target !== null) openSession(target)
        }
      }
      const toggleAutoJump = async (next) => {
        if (autoJumpBusy) return
        setAutoJumpBusy(true)
        setAutoJumpMessage(null)
        try {
          const data = await saveHostSettings(sessionId, { autoJump: next })
          if (!aliveRef.current) return
          setAutoJump(data.autoJump === true)
        } catch (error) {
          if (!aliveRef.current) return
          setAutoJumpMessage({ kind: 'error', text: t('autojump.failed', { message: error instanceof Error ? error.message : String(error) }) })
        } finally {
          if (aliveRef.current) setAutoJumpBusy(false)
        }
      }
      const openSettings = () => {
        setSettingsDraft(limitsToDraft(limits))
        setSettingsOpen(true)
        setSettingsMessage(settingsLoadFailed ? { kind: 'error', text: t('settings.loadFailed') } : null)
      }
      const persistSettings = async (body, successKey) => {
        if (settingsBusy) return
        setSettingsBusy(true)
        setSettingsMessage(null)
        try {
          const data = await saveHostSettings(sessionId, body)
          if (!aliveRef.current) return
          setLimits(data.thresholds)
          setCustomLimits(data.custom === true)
          setSettingsDraft(limitsToDraft(data.thresholds))
          setSettingsMessage({ kind: 'success', text: t(successKey) })
        } catch (error) {
          if (!aliveRef.current) return
          setSettingsMessage({
            kind: 'error',
            text: t('settings.saveFailed', { message: error instanceof Error ? error.message : String(error) }),
          })
        } finally {
          if (aliveRef.current) setSettingsBusy(false)
        }
      }
      const saveSettings = async () => {
        const next = draftLimits(settingsDraft)
        if (next === null) {
          setSettingsMessage({ kind: 'error', text: t('settings.invalid') })
          return
        }
        await persistSettings({ thresholds: next }, 'settings.saved')
      }
      const resetSettings = async () => {
        await persistSettings({ reset: true }, 'settings.resetDone')
      }
      const actions = [
        { key: 'confirm', line: '/handover confirm', label: t('action.confirm'), variant: 'dsh-ch-primary' },
        { key: 'defer', line: '/handover defer', label: t('action.defer'), variant: '' },
        { key: 'resume', line: '/handover resume', label: t('action.resume'), variant: '' },
        { key: 'cancel', line: '/handover cancel', label: t('action.cancel'), variant: 'dsh-ch-danger' },
      ]
      const trigger = h('span', {
        ref: rootRef,
        className: 'dsh-ch-root',
        style: { anchorName },
      }, h('button', {
        type: 'button',
        className: `dsh-ch-trigger ${tone}`.trim(),
        'aria-label': t('trigger.aria', { percent: info.percent, state: stateText }),
        'aria-haspopup': 'dialog',
        'aria-expanded': openNow,
        title: t('trigger.aria', { percent: info.percent, state: stateText }),
        'data-context-handover-trigger': true,
        onClick: () => { setOpen(value => !value) },
      },
      h('span', { className: 'dsh-ch-dot', 'aria-hidden': true }),
      h('span', null, t('trigger', { percent: info.percent, state: stateText })),
      h('span', { className: 'dsh-ch-chev', 'aria-hidden': true }, '▾')))

      const panel = !openNow ? null : h(Portal, { onKeyDown: (event) => { if (event.key === 'Escape') setOpen(false) } },
        h('div', {
          ref: panelRef,
          className: 'dsh-ch-panel',
          style: { positionAnchor: anchorName },
          role: 'dialog',
          'aria-label': t('panel.title'),
          'data-context-handover-panel': true,
        },
        h('div', { className: 'dsh-ch-head' },
          h('div', { className: 'dsh-ch-heading' },
            h('div', { className: 'dsh-ch-title' }, t('panel.title'),
              customLimits ? h('span', { className: 'dsh-ch-badge', 'data-context-handover-custom': true }, t('settings.custom')) : null),
            h('div', { className: 'dsh-ch-desc' }, t('panel.desc'))),
          h('button', { type: 'button', className: 'dsh-ch-close', 'aria-label': t('action.close'), onClick: () => { setOpen(false); setResult(null) } }, '×')),
        h('div', { className: 'dsh-ch-meter', 'data-context-handover-meter': true },
          h('div', { className: 'dsh-ch-meter-row' },
            h('span', { className: 'dsh-ch-usage' }, t('panel.usage', { percent: info.percent })),
            h('span', { className: 'dsh-ch-line' }, t('panel.line', { line: limits.handover }))),
          h('div', { className: 'dsh-ch-track', 'aria-hidden': true },
            h('div', { className: `dsh-ch-fill ${tone}`.trim(), style: { width: `${info.percent}%` } })),
          h('div', { className: 'dsh-ch-state' }, stateText)),
        h('div', { className: 'dsh-ch-actions', 'data-context-handover-actions': true },
          ...actions.map(action => h('button', {
            key: action.key,
            type: 'button',
            className: `dsh-ch-btn ${action.variant}`.trim(),
            'data-context-handover-action': action.key,
            disabled: pending !== null,
            onClick: () => { void runAction(action.key, action.line) },
          }, pending === action.key ? t('action.working') : action.label))),
        result === null ? null : h('div', {
          className: `dsh-ch-result ${result.kind === 'error' ? 'dsh-ch-error' : ''}`.trim(),
          role: result.kind === 'error' ? 'alert' : 'status',
          'data-context-handover-result': result.kind,
        }, result.text),
        h('label', { className: 'dsh-ch-autojump', title: t('autojump.hint') },
          h('input', {
            type: 'checkbox',
            checked: autoJump,
            disabled: autoJumpBusy || pending !== null,
            'data-context-handover-autojump': true,
            onChange: (event) => { void toggleAutoJump(event.target.checked) },
          }),
          h('span', null, t('autojump.label'))),
        autoJumpMessage === null ? null : h('div', {
          className: 'dsh-ch-settings-msg dsh-ch-error',
          role: 'alert',
          'data-context-handover-autojump-message': 'error',
        }, autoJumpMessage.text),
        !settingsOpen ? null : h('div', { className: 'dsh-ch-settings', 'data-context-handover-settings': true },
          h('div', { className: 'dsh-ch-settings-title' }, t('settings.title')),
          h('div', { className: 'dsh-ch-settings-grid' },
            ...LIMIT_FIELDS.map(key => h('label', { key, className: 'dsh-ch-field' },
              h('span', { className: 'dsh-ch-field-label' }, t(`settings.${key}`)),
              h('span', { className: 'dsh-ch-input-row' },
                h('input', {
                  type: 'number',
                  className: 'dsh-ch-input',
                  min: MIN_PERCENT,
                  max: MAX_URGENT,
                  step: 1,
                  value: settingsDraft[key],
                  'aria-label': t(`settings.${key}`),
                  'data-context-handover-threshold': key,
                  disabled: settingsBusy,
                  onChange: (event) => {
                    const value = event.target.value
                    setSettingsDraft(previous => ({ ...previous, [key]: value }))
                  },
                }),
                h('span', null, '%')))),
          ),
          h('div', { className: 'dsh-ch-settings-hint' }, t('settings.hint')),
          settingsMessage === null ? null : h('div', {
            className: `dsh-ch-settings-msg ${settingsMessage.kind === 'error' ? 'dsh-ch-error' : ''}`.trim(),
            role: settingsMessage.kind === 'error' ? 'alert' : 'status',
            'data-context-handover-settings-message': settingsMessage.kind,
          }, settingsMessage.text),
          h('div', { className: 'dsh-ch-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-ch-btn dsh-ch-primary',
              disabled: settingsBusy,
              'data-context-handover-settings-save': true,
              onClick: () => { void saveSettings() },
            }, settingsBusy ? t('settings.saving') : t('settings.save')),
            h('button', {
              type: 'button',
              className: 'dsh-ch-btn',
              disabled: settingsBusy,
              'data-context-handover-settings-reset': true,
              onClick: () => { void resetSettings() },
            }, t('settings.reset')),
            h('button', {
              type: 'button',
              className: 'dsh-ch-btn',
              disabled: settingsBusy,
              onClick: () => { setSettingsOpen(false); setSettingsMessage(null) },
            }, t('settings.cancel')))),
        h('div', { className: 'dsh-ch-links' },
          h('button', {
            type: 'button',
            className: 'dsh-ch-help-toggle',
            'aria-expanded': settingsOpen,
            'data-context-handover-settings-toggle': true,
            onClick: () => {
              if (settingsOpen) { setSettingsOpen(false); setSettingsMessage(null) } else openSettings()
            },
          }, settingsOpen ? t('action.hideSettings') : t('action.settings')),
          h('button', {
            type: 'button',
            className: 'dsh-ch-help-toggle',
            'aria-expanded': helpOpen,
            'data-context-handover-help-toggle': true,
            onClick: () => { setHelpOpen(value => !value) },
          }, helpOpen ? t('action.hideHelp') : t('action.help')),
          h('button', {
            type: 'button',
            className: 'dsh-ch-help-toggle',
            'aria-expanded': cleanOpen,
            'data-context-handover-clean-toggle': true,
            onClick: () => { setCleanOpen(value => !value) },
          }, t('action.clean'))),
        !cleanOpen ? null : h('div', { className: 'dsh-ch-clean', 'data-context-handover-clean': true },
          h('div', { className: 'dsh-ch-clean-title' }, t('clean.title')),
          h('p', { className: 'dsh-ch-clean-hint' }, t('clean.hint')),
          h('div', { className: 'dsh-ch-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-ch-btn dsh-ch-danger',
              disabled: pending !== null,
              'data-context-handover-clean-confirm': true,
              onClick: () => { void runAction('clean', '/handover clean --yes') },
            }, pending === 'clean' ? t('action.working') : t('clean.confirm')),
            h('button', {
              type: 'button',
              className: 'dsh-ch-btn',
              disabled: pending !== null,
              onClick: () => { setCleanOpen(false) },
            }, t('clean.cancel')))),
        !helpOpen ? null : h('div', { className: 'dsh-ch-help', 'data-context-handover-help': true },
          h('div', { className: 'dsh-ch-help-title' }, t('help.title')),
          h('p', null, t('help.what')),
          h('p', null, t('help.confirm')),
          h('p', null, t('help.defer')),
          h('p', null, t('help.cancel')),
          h('p', null, t('help.commands')))))

      return h(React.Fragment, null, h('style', null, css), trigger, panel)
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote:commands', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, {
          zh,
          en,
          de: en,
          es: en,
          fr: en,
          ja: en,
          pt: en,
          ru: en,
        }), 'context-handover: dictionaries')

        const runHandoverCommand = (sessionId) => async (line) => {
          try {
            const response = await ctx.remote.commands.execute(sessionId, line, [])
            if (response === null || typeof response !== 'object' || response.ok !== true) {
              return { kind: 'error', text: response?.error?.message || '' }
            }
            const result = response.value?.result
            if (result === undefined || result === null) return { kind: 'error', text: '' }
            return { kind: result.kind === 'error' ? 'error' : 'success', text: result.text || '' }
          } catch (error) {
            return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
          }
        }

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'context-handover',
          order: 20,
          locale: NS,
          inject: (sessionId) => ({
            runHandoverCommand: runHandoverCommand(sessionId),
            openSession: (id) => { ctx.uiWorkspace?.openSession?.(id) },
          }),
        }, HandoverDock))
      },
      jumpTargetFromConfirmText: confirmNewSessionId,
    }
  },
})
