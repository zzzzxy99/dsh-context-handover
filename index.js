/**
 * dsh-context-handover — 上下文续接（通用版）M1 原型，Host-only。
 *
 * 只做最小闭环：用量提醒 + 交接卡（模板 v2）+ 用户命令确认 → 同工作区新建会话 → 投首句 → 旧会话留可见提示。
 * 确认/交付只由用户的 `/handover confirm` 命令触发，模型只写 draft 卡；不联网、不调模型、不自动安装。
 * 新会话开始第一步时插件自动把卡头从 delivered 标成 accepted，模型不改卡头。
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'context-handover'
export const inject = ['tokenMeter', 'commands', 'sessionController', 'agents']
export const SOURCE_KIND = 'context-handover'
export const TEMPLATE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'TEMPLATE-v2.md')

export const DEFAULTS = Object.freeze({
  enabled: true,
  preset: 'daily',
  dir: '.dsh-handover',
  windowTokens: null,
})

export const DEFAULT_THRESHOLD_PERCENTS = Object.freeze({ yellow: 43, preheat: 52, handover: 57, urgent: 65 })
export const THRESHOLD_LIMITS = Object.freeze({ min: 5, maxUrgent: 68 })
export const SETTINGS_ROUTE = '/api/context-handover/settings'
const THRESHOLD_KEYS = Object.freeze(['yellow', 'preheat', 'handover', 'urgent'])
const RATIOS = Object.freeze(Object.fromEntries(THRESHOLD_KEYS.map(key => [key, DEFAULT_THRESHOLD_PERCENTS[key] / 100])))
export const PRESETS = Object.freeze({ daily: RATIOS, code: RATIOS })

const HANDOVER_ID = /^H-\d{8}-\d{2}$/
const CARD_FILE = /^(H-\d{8}-\d{2})\.md$/
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const FIELD = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/

export const CARD_FIELDS = Object.freeze([
  'handover', 'id', 'created', 'from_session', 'to_session', 'trigger', 'pressure_tokens', 'status',
  'confirmed_at', 'confirm_source', 'confirmed_hash',
])
export const HASH_FIELDS = Object.freeze(['handover', 'id', 'created', 'from_session', 'trigger', 'pressure_tokens'])

export function resolveSettings(input = {}) {
  const out = { ...DEFAULTS }
  if (!input || typeof input !== 'object') return out
  if (typeof input.enabled === 'boolean') out.enabled = input.enabled
  if (input.preset === 'code' || input.preset === 'daily') out.preset = input.preset
  if (typeof input.dir === 'string' && input.dir.trim() !== '') out.dir = input.dir.trim()
  const window = Number(input.windowTokens)
  if (Number.isFinite(window) && window > 0) out.windowTokens = Math.round(window)
  return out
}

/** 校验用户自定义的四个整数百分比；null 表示恢复默认（没有覆盖值）。 */
export function validateThresholdPercents(input) {
  if (input === null) return { ok: true, value: null }
  if (input === undefined || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: `提醒数值必须包含 ${THRESHOLD_KEYS.join('、')} 四个整数百分比（范围 ${THRESHOLD_LIMITS.min}–${THRESHOLD_LIMITS.maxUrgent}）。` }
  }
  const values = {}
  for (const key of THRESHOLD_KEYS) {
    const raw = input[key]
    const number = typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN
    if (!Number.isInteger(number) || number < THRESHOLD_LIMITS.min || number > THRESHOLD_LIMITS.maxUrgent) {
      return { ok: false, error: `四个数都要填整数百分比，范围 ${THRESHOLD_LIMITS.min}–${THRESHOLD_LIMITS.maxUrgent}；红灯不要高于 ${THRESHOLD_LIMITS.maxUrgent}%（留在自动压缩线之前）。` }
    }
    values[key] = number
  }
  if (!(values.yellow < values.preheat && values.preheat < values.handover && values.handover < values.urgent)) {
    return { ok: false, error: '四个数要从低到高：开始想收尾 < 开始准备 < 可以交接 < 快满了。' }
  }
  return { ok: true, value: values }
}

/** 读取一个工作区的有效档位；坏数据或没设置时回退默认。 */
export function effectiveThresholdPercents(state) {
  const stored = state?.customThresholds
  if (stored === undefined || stored === null) {
    return { values: DEFAULT_THRESHOLD_PERCENTS, custom: false }
  }
  const checked = validateThresholdPercents(stored)
  return checked.ok && checked.value !== null
    ? { values: checked.value, custom: true }
    : { values: DEFAULT_THRESHOLD_PERCENTS, custom: false }
}

export function handoverDir(cwd, settings = DEFAULTS) {
  return isAbsolute(settings.dir) ? settings.dir : join(cwd, settings.dir)
}

export function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

/* ------------------------------ 文件与状态 ------------------------------ */

export function writeFileAtomicSync(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}-${randomUUID()}`
  let fd
  try {
    fd = openSync(temp, 'w')
    writeFileSync(fd, data, 'utf8')
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(temp, path)
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
    try { unlinkSync(temp) } catch {}
    throw error
  }
}

export async function writeFileAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}-${randomUUID()}`
  let fd
  try {
    fd = openSync(temp, 'w')
    writeFileSync(fd, data, 'utf8')
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    let lastError
    for (let attempt = 0; attempt <= 7; attempt += 1) {
      try {
        renameSync(temp, path)
        return
      } catch (error) {
        lastError = error
        if (!['EACCES', 'EBUSY', 'EPERM'].includes(error?.code) || attempt >= 7) break
        await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)))
      }
    }
    throw lastError
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
    try { unlinkSync(temp) } catch {}
    throw error
  }
}

export function defaultState() {
  return { version: 1, latest: null, cards: [], deferred: {}, awaitingAccept: {}, customThresholds: null, autoJump: false }
}

export function statePathFor(dir) {
  return join(dir, 'state.json')
}

/** 读插件自己的索引/静默状态；缺文件或格式不对就退回空状态（卡头状态才是唯一真相）。 */
export function readState(dir) {
  try {
    const raw = readFileSync(statePathFor(dir), 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultState()
    const handle = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {})
    const custom = parsed.customThresholds === undefined || parsed.customThresholds === null
      ? { ok: true, value: null }
      : validateThresholdPercents(parsed.customThresholds)
    return {
      version: 1,
      latest: typeof parsed.latest === 'string' ? parsed.latest : null,
      cards: Array.isArray(parsed.cards) ? parsed.cards.filter((id) => typeof id === 'string') : [],
      deferred: handle(parsed.deferred),
      awaitingAccept: handle(parsed.awaitingAccept),
      customThresholds: custom.ok ? custom.value : null,
      autoJump: parsed.autoJump === true,
    }
  } catch {
    return defaultState()
  }
}

export function writeState(dir, state) {
  writeFileAtomicSync(statePathFor(dir), `${JSON.stringify(state, null, 2)}\n`)
}

export function scanCards(dir) {
  try {
    return readdirSync(dir)
      .filter((entry) => CARD_FILE.test(entry))
      .map((entry) => CARD_FILE.exec(entry)[1])
      .sort()
  } catch {
    return []
  }
}

/** 刷新插件维护的索引（只记卡列表和最新指针，不抄卡头状态）。 */
export function refreshIndex(dir) {
  const state = readState(dir)
  const cards = scanCards(dir)
  state.cards = cards
  state.latest = cards.length > 0 ? cards[cards.length - 1] : null
  try { writeState(dir, state) } catch {}
  return state
}

/* ------------------------------ 卡头解析 ------------------------------ */

function unquote(value) {
  const text = value.trim()
  if (text.length >= 2
    && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1)
  }
  return text
}

/** 读卡头的简单 `key: value` 行（模板 v2）。 */
export function parseCard(text) {
  if (typeof text !== 'string') return null
  const match = FRONT_MATTER.exec(text)
  if (match === null) return null
  const fields = {}
  for (const line of match[1].split(/\r?\n/)) {
    const field = FIELD.exec(line)
    if (field === null) continue
    fields[field[1]] = unquote(field[2])
  }
  return {
    fields,
    eol: match[1].includes('\r\n') ? '\r\n' : '\n',
    headLength: match[0].length,
  }
}

/** 只改机器头里列出的字段，正文与其他字段原样保留。 */
export function updateCardHeader(text, changes) {
  const match = FRONT_MATTER.exec(text)
  if (match === null) throw new Error('交接卡没有 YAML 头（--- ... ---）')
  const eol = match[1].includes('\r\n') ? '\r\n' : '\n'
  const seen = new Set()
  const lines = match[1].split(/\r?\n/).map((line) => {
    const field = FIELD.exec(line)
    if (field !== null && Object.prototype.hasOwnProperty.call(changes, field[1])) {
      seen.add(field[1])
      return `${field[1]}: ${changes[field[1]]}`
    }
    return line
  })
  for (const key of Object.keys(changes)) {
    if (!seen.has(key)) throw new Error(`交接卡头里没有 ${key} 字段`)
  }
  const afterFence = match[0].endsWith('\r\n') ? '\r\n' : (match[0].endsWith('\n') ? '\n' : '')
  return `---${eol}${lines.join(eol)}${eol}---${afterFence}` + text.slice(match[0].length)
}

/** 规范化正文：统一换行、逐行去行尾空白、去首尾空行。 */
export function normalizeBody(body) {
  const lines = String(body).replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/[ \t]+$/g, ''))
  while (lines.length > 0 && lines[0] === '') lines.shift()
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.join('\n')
}

/**
 * confirmed_hash：只对卡头关键字段（HASH_FIELDS，值去首尾空白、固定顺序）+ 规范化正文算 SHA-256 十六进制。
 * status / to_session / confirmed_* / 未知字段不参与，插件改写它们不会使确认失效。
 */
export function canonicalCardHash(text) {
  const card = parseCard(text)
  if (card === null) throw new Error('交接卡没有 YAML 头，算不了确认哈希')
  const head = HASH_FIELDS.map((key) => `${key}=${String(card.fields[key] ?? '').trim()}`).join('\n')
  const body = normalizeBody(text.slice(card.headLength))
  return createHash('sha256').update(`head\n${head}\n---body---\n${body}\n`, 'utf8').digest('hex')
}

/**
 * 校验卡能不能由当前会话用户确认/交付。
 * 返回 kind: 'draft' | 'confirmed' | 'delivered'，或 ok:false + error。
 */
export function inspectCard({ text, handoverId, fromSessionId, latestId }) {
  if (!HANDOVER_ID.test(handoverId)) {
    return { ok: false, error: '交接卡编号要写成 H-YYYYMMDD-NN，例如 H-20261228-01' }
  }
  const card = parseCard(text)
  if (card === null) return { ok: false, error: '交接卡没有 YAML 头（--- ... ---）' }
  const f = card.fields
  if (f.handover !== '2') return { ok: false, error: '不是通用交接模板 v2 的卡（handover 应为 2）' }
  const missing = CARD_FIELDS.filter((key) => f[key] === undefined)
  if (missing.length > 0) return { ok: false, error: `卡头缺少字段：${missing.join('、')}（请按模板 ${TEMPLATE_PATH} 写）` }
  if (f.id !== handoverId) return { ok: false, error: `卡头 id 是 ${f.id ?? '（空）'}，不是 ${handoverId}` }
  if (f.from_session !== fromSessionId) {
    return { ok: false, error: `这张卡的 from_session 不是当前会话（当前是 ${fromSessionId}）` }
  }
  const hasTo = typeof f.to_session === 'string' && f.to_session.trim() !== '' && f.to_session.trim() !== 'null'
  const status = f.status
  if (status === 'cancelled') return { ok: false, error: `交接卡 ${handoverId} 已取消` }
  if (status === 'delivered' || status === 'accepted') {
    if (!hasTo) return { ok: false, error: `卡头 status 是 ${status}，但 to_session 是空的` }
    return { ok: true, kind: 'delivered', fields: f, toSessionId: f.to_session.trim() }
  }
  if (latestId !== handoverId) {
    return { ok: false, error: `只确认当前工作区的最新卡；最新的卡是 ${latestId ?? '（没有）'}，不是 ${handoverId}` }
  }
  if (status === 'draft') {
    if (hasTo) return { ok: false, error: '草稿卡的 to_session 应该是 null' }
    return { ok: true, kind: 'draft', fields: f }
  }
  if (status === 'confirmed') {
    const has = (value) => typeof value === 'string' && value.trim() !== '' && value.trim() !== 'null'
    if (!has(f.confirmed_at) || !has(f.confirm_source) || !has(f.confirmed_hash)) {
      return { ok: false, error: '卡头 status 是 confirmed，但缺少 confirmed_at / confirm_source / confirmed_hash' }
    }
    return { ok: true, kind: 'confirmed', fields: f, toSessionId: hasTo ? f.to_session.trim() : null }
  }
  return { ok: false, error: `不认识卡头状态 ${status ?? '（空）'}` }
}

/* ------------------------------ 提醒（按窗口百分比） ------------------------------ */

function wan(value) {
  return `${Number((value / 10_000).toFixed(1))} 万`
}

export function windowFor(reading, settings = DEFAULTS) {
  const window = reading?.contextWindow
  if (typeof window === 'number' && Number.isFinite(window) && window > 0) return window
  if (typeof settings.windowTokens === 'number' && Number.isFinite(settings.windowTokens) && settings.windowTokens > 0) return settings.windowTokens
  return null
}

export function thresholdsFor(window, settings = DEFAULTS, customPercents = null) {
  const checked = customPercents === null || customPercents === undefined
    ? null
    : validateThresholdPercents(customPercents)
  const ratios = checked?.ok && checked.value !== null
    ? Object.fromEntries(THRESHOLD_KEYS.map(key => [key, checked.value[key] / 100]))
    : (PRESETS[settings.preset] ?? PRESETS.daily)
  return {
    yellowAt: Math.round(window * ratios.yellow),
    preheatAt: Math.round(window * ratios.preheat),
    handoverAt: Math.round(window * ratios.handover),
    urgentAt: Math.round(window * ratios.urgent),
  }
}

export function bandOf(pressure, thresholds) {
  if (pressure >= thresholds.urgentAt) return 4
  if (pressure >= thresholds.handoverAt) return 3
  if (pressure >= thresholds.preheatAt) return 2
  if (pressure >= thresholds.yellowAt) return 1
  return 0
}

export function crossingText(band, pressure, thresholds, settings = DEFAULTS, templatePath = TEMPLATE_PATH) {
  const now = wan(pressure)
  const hand = wan(thresholds.handoverAt)
  const code = settings.preset === 'code'
  switch (band) {
    case 1:
      return `【自动提醒】上下文约 ${now}，交接线 ${hand}。可以开始想收尾；手头这一步照常做完。`
    case 2:
      return `【自动提醒】上下文约 ${now}，交接线 ${hand}。接下来每轮开头会再提醒一次；${code ? '到任务边界再交接（提交/测试通过/后台任务收尾）。' : '做完手头这一步，找个安全的地方准备交接。'}`
    case 3:
      if (code) {
        return `【自动提醒】到交接线了：约 ${now} / 交接线 ${hand}。到任务边界再交接（提交/测试通过/后台任务收尾）；不要自动起草，等用户说“现在起草交接卡”再按模板 ${templatePath} 写 draft，再由用户点“现在交接”或输入 /handover confirm 确认。`
      }
      return `【自动提醒】到交接线了：约 ${now} / 交接线 ${hand}。手头这一步做完后，按模板 ${templatePath} 起草交接卡，写到 ${settings.dir}/H-YYYYMMDD-NN.md；写好后请用户点“现在交接”或输入 /handover confirm 确认。`
    case 4:
      return `【自动提醒】上下文约 ${now}，快碰到自动压缩线了。尽快找安全的地方收尾、交接；不用中途硬停。`
    default:
      return ''
  }
}

export function standingText(band, pressure, thresholds, settings = DEFAULTS) {
  const now = wan(pressure)
  const hand = wan(thresholds.handoverAt)
  const code = settings.preset === 'code'
  if (band >= 4) return `【自动提醒】上下文约 ${now}。快满了，尽快找安全的地方收尾、交接，不用中途硬停。`
  if (band >= 3) {
    return code
      ? `【自动提醒】上下文约 ${now}。到交接线了；到任务边界再交接，等用户说“现在起草交接卡”再写 draft。`
      : `【自动提醒】上下文约 ${now}。到交接线了；可以按模板写交接卡，写好后请用户点“现在交接”或输入 /handover confirm。`
  }
  if (band >= 2) {
    return code
      ? `【自动提醒】上下文约 ${now} / 交接线 ${hand}。到任务边界再交接（提交/测试通过/后台任务收尾）。`
      : `【自动提醒】上下文约 ${now} / 交接线 ${hand}。做完手头这一步，找个安全的地方准备交接。`
  }
  return ''
}

export function makeMeterNotice(text) {
  // 用量提醒要让人一眼看见：DSH 只把 source.kind === 'user' 画成顶层普通气泡。
  // 保留【自动提醒】文字前缀与 origin；它是一条自动提醒，不是真实用户输入。
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user', origin: SOURCE_KIND },
  })
}

/* ------------------------------ 首句 / 旧会话提示 ------------------------------ */

export function buildFirstPrompt(handoverId, cardPath) {
  return [
    '【上下文续接 · 接手提示（来源：context-handover）】',
    `这是一次会话交接新建的接手会话。请先读交接卡：${cardPath}`,
    '按卡上的「现在到哪」「下一步」接着干。先用几句话向用户复述现状、下一步和待拍板的事；交接本身用户已在旧会话确认过（/handover confirm），不再二次确认，复述完若没有需要用户拍板的事就直接接着干。',
    '卡上标着 [待用户拍板] 或 [存疑] 的事仍先问用户再动。卡头状态不用你改：本插件会在你开始后自动把 delivered 标成 accepted。',
  ].join('\n')
}

export function makeFirstMessage(handoverId, cardPath) {
  const text = buildFirstPrompt(handoverId, cardPath)
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: SOURCE_KIND,
      form: 'notice',
      summary: `上下文续接：新会话接手，读卡接着干`,
    },
  })
}

/**
 * 交付成功后留在旧会话的可见提示。DSH 0.4.0-rc.1 只把 source.kind === 'user'
 * 的消息画成普通对话气泡；其他来源会进折叠的上下文行/“已完成”区域。所以显示成
 * 普通气泡，保留【自动交接】前缀，source.origin 仍记真实来源；它不是一条真实用户指令。
 */
export function makeOldSessionNotice(handoverId, newSessionId, title) {
  const label = typeof title === 'string' && title !== '' ? title : `交接 ${handoverId}`
  // 用户 12-31 要求：气泡里不显示那串会话号（看着像噪音）；会话号仍保留在命令结果和卡头 to_session 里。
  const text = `【自动交接】新会话已开：${label}。请到侧栏点开它继续。旧会话这一轮到此收尾，后续在新会话里继续。`
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'user',
      origin: SOURCE_KIND,
    },
  })
}

/* ------------------------------ 交付与尾巴清点 ------------------------------ */

export async function collectPendingWork(ctx, agent) {
  const blockers = []
  const service = (key) => (typeof ctx.get === 'function' ? ctx.get(key) : undefined)
  const sessionId = agent?.session?.id ?? agent?.id
  const placementBlockers = (label, state) => {
    const queued = Array.isArray(state?.queue)
      ? state.queue.filter((item) => item?.placement === 'queued' || item?.placement === 'steering')
      : []
    if (queued.length > 0) blockers.push(`${label}还有 ${queued.length} 条排队消息（旧会话收尾后可能再被它们转起来）`)
    if (Array.isArray(state?.pendingInput) && state.pendingInput.length > 0) {
      blockers.push(`${label}还在等待输入（${state.pendingInput.join('、')}）`)
    }
  }
  if (typeof ctx.sessionController?.state === 'function') {
    try {
      const own = await ctx.sessionController.state({ sessionId }, new AbortController().signal)
      placementBlockers('本会话', own)
    } catch (error) {
      blockers.push(`本会话的排队消息状态：读取失败（${errorText(error)}），无法确认`)
    }
  } else {
    blockers.push('本会话的排队消息状态：找不到状态接口，无法确认')
  }

  const jobs = service('jobs')
  if (jobs === undefined || typeof jobs.list !== 'function') {
    blockers.push('后台任务：找不到可用的后台任务清单接口，无法确认有没有没收尾的后台任务')
  } else {
    try {
      const list = jobs.list(sessionId) ?? []
      for (const job of list) {
        if (job === null || typeof job !== 'object') continue
        if (job.owner !== sessionId) continue
        if (job.status === 'running' || job.status === 'stopping') {
          blockers.push(`后台任务 ${job.id}${job.label ? `（${job.label}）` : ''}还在${job.status === 'stopping' ? '停' : '运行'}`)
        }
      }
    } catch (error) {
      blockers.push(`后台任务：读清单失败（${errorText(error)}），无法确认`)
    }
  }

  const subagents = service('subagents')
  if (subagents === undefined || typeof subagents.listDescendants !== 'function') {
    blockers.push('子代理：找不到可用的子代理清单接口，无法确认有没有还在跑的子代理')
  } else {
    let entries = null
    try {
      entries = (await subagents.listDescendants(sessionId)) ?? []
    } catch (error) {
      blockers.push(`子代理：读清单失败（${errorText(error)}），无法确认`)
    }
    if (entries !== null) {
      for (const entry of entries) {
        if (entry?.kind === 'diagnostic') {
          blockers.push(`子代理清单读不全：${entry.id}（${entry.reason}）`)
          continue
        }
        if (entry?.kind !== 'child') continue
        const label = `子代理 ${entry.path ?? entry.id}${entry.label ? `（${entry.label}）` : ''}`
        if (entry.mode === 'external') {
          blockers.push(`${label}是外部子代理，本机查不到运行状态，无法确认是否还在跑`)
          continue
        }
        if (typeof ctx.sessionController?.state !== 'function') {
          blockers.push(`${label}：找不到会话状态接口，无法确认是否还在跑`)
          continue
        }
        try {
          const childState = await ctx.sessionController.state({ sessionId: entry.id }, new AbortController().signal)
          if (childState?.running === true) blockers.push(`${label}还在跑`)
          else placementBlockers(label, childState)
        } catch (error) {
          blockers.push(`${label}：读不到它的状态（${errorText(error)}），无法确认是否还在跑`)
        }
      }
    }
  }

  const terminals = service('terminals')
  if (terminals !== undefined) {
    if (typeof terminals.list === 'function') {
      try {
        const list = terminals.list(agent) ?? []
        for (const terminal of list) {
          if (terminal?.status?.kind === 'running') {
            blockers.push(`终端 ${terminal.name ?? terminal.sessionId ?? '（未命名）'}里还有进程在跑`)
          }
        }
        if (list.length === 0 && typeof terminals.hasOwnerActivity === 'function' && terminals.hasOwnerActivity(agent)) {
          blockers.push('终端：有一个终端正在启动（还没出现在清单里）')
        }
      } catch (error) {
        blockers.push(`终端：读清单失败（${errorText(error)}），无法确认`)
      }
    } else if (typeof terminals.hasOwnerActivity === 'function') {
      try {
        if (terminals.hasOwnerActivity(agent)) blockers.push('终端：本会话还开着终端，但服务查不到进程状态，无法确认是否还在跑')
      } catch (error) {
        blockers.push(`终端：检查失败（${errorText(error)}），无法确认`)
      }
    }
  }
  // 侧栏里用户自己开的终端（Web 终端）归 terminalController 管，不在 terminals 注册表里；
  // 只算「shell 正在跑命令」的，空闲停在提示符的不拦。
  const terminalController = service('terminalController')
  if (terminalController !== undefined && typeof terminalController.list === 'function') {
    try {
      const list = (await terminalController.list(sessionId)) ?? []
      for (const terminal of list) {
        if (terminal === null || typeof terminal !== 'object') continue
        if (terminal.state !== 'running') continue
        const title = typeof terminal.title === 'string' && terminal.title !== '' ? terminal.title : String(terminal.id ?? '（未命名）')
        let activity = 'unknown'
        if (typeof terminalController.inspectActivity === 'function') {
          try {
            activity = await terminalController.inspectActivity(agent, terminal.id)
          } catch {
            activity = 'unknown'
          }
        }
        if (activity === 'busy') blockers.push(`终端 ${title} 里还在跑命令`)
        else if (activity === 'unknown') blockers.push(`终端 ${title} 开着，但查不到里面是否还在跑命令，无法确认`)
      }
    } catch (error) {
      blockers.push(`终端：读清单失败（${errorText(error)}），无法确认`)
    }
  }
  return { blockers }
}

/** 看新会话里有没有本插件为这张卡投过的首句；读不到返回 undefined。 */
export function promptAlreadyDelivered(session, handoverId) {
  if (session === null || typeof session !== 'object' || typeof session.snapshotEvents !== 'function') return undefined
  let events
  try { events = session.snapshotEvents() } catch { return undefined }
  if (!Array.isArray(events)) return undefined
  const isOurs = (message) => {
    if (message?.source?.kind !== SOURCE_KIND) return false
    const blocks = Array.isArray(message.content) ? message.content : []
    const text = blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n')
    return text.includes(handoverId)
  }
  for (const event of events) {
    if (event?.type === 'user/message') {
      if (isOurs(event.data)) return true
    } else if (event?.type === 'agent/inbox/spliced') {
      const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted : []
      if (inserted.some((message) => isOurs(message))) return true
    }
  }
  return false
}

async function resolveTargetAgent(ctx, sessionId) {
  let target
  if (typeof ctx.agents?.get === 'function') target = ctx.agents.get(sessionId)
  if (target !== undefined) return target
  if (typeof ctx.sessionController.resolveAgent !== 'function') return undefined
  let found
  try {
    found = await ctx.sessionController.resolveAgent(sessionId)
  } catch (error) {
    const wrapped = new Error(`解析会话 ${sessionId} 的 Agent 失败：${errorText(error)}`)
    wrapped.code = error?.code
    throw wrapped
  }
  if (found?.error !== undefined) {
    const wrapped = new Error(`拿不到会话 ${sessionId} 的 Agent：${found.error.message ?? found.error.code ?? String(found.error)}`)
    wrapped.code = found.error.code
    throw wrapped
  }
  return found?.agent ?? found
}

function sessionListed(workspace, sessionId) {
  const ids = workspace?.sessionIds
  if (Array.isArray(ids)) return ids.includes(sessionId)
  if (ids && typeof ids.includes === 'function') return ids.includes(sessionId)
  if (ids && typeof ids.has === 'function') return ids.has(sessionId)
  return false
}

function workspaceFor(ctx, sessionId) {
  const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
  if (registry === undefined || typeof registry.list !== 'function') return undefined
  try {
    return registry.list().find((workspace) => sessionListed(workspace, sessionId))
  } catch (error) {
    ctx.logger?.warn?.('context-handover: 读工作区列表失败，退回按当前目录建会话', error)
    return undefined
  }
}

function topLevel(agent) {
  const session = agent?.session
  if (session === undefined || session === null) throw new Error('交接命令只能在会话里使用')
  const header = session.header ?? {}
  if (header.origin === 'subagent' || header.origin === 'side' || header.parentSession !== undefined) {
    throw new Error('只在顶层会话可用；子会话、侧会话不交接')
  }
  const cwd = header.cwd
  if (typeof cwd !== 'string' || cwd === '') throw new Error('当前会话没有记录工作目录（cwd）')
  return { session, cwd }
}

/** `/handover confirm` 省略卡号时：取当前工作区最新卡，但必须属于本会话。 */
function resolveLatestConfirmId(ctx, settings, agent) {
  const { session, cwd } = topLevel(agent)
  const dir = handoverDir(cwd, settings)
  const cards = scanCards(dir)
  const latest = cards.length > 0 ? cards[cards.length - 1] : null
  if (latest === null) {
    throw new Error('当前工作区还没有交接卡；请先让模型按模板写一张 draft 卡，再用 /handover confirm 确认。')
  }
  let text
  try {
    text = readFileSync(join(dir, `${latest}.md`), 'utf8')
  } catch (error) {
    throw new Error(`读不到最新交接卡 ${latest}.md：${errorText(error)}`)
  }
  const card = parseCard(text)
  if (card === null) throw new Error(`最新交接卡 ${latest} 没有 YAML 头（--- ... ---）`)
  if (card.fields.from_session !== session.id) {
    throw new Error(`当前工作区的最新卡是 ${latest}，但它不是本会话的卡（from_session 不是当前会话）；只确认当前工作区最新卡，请先处理这张卡。`)
  }
  if (card.fields.status === 'cancelled') {
    throw new Error(`当前工作区的最新卡 ${latest} 已取消；没有可确认的草稿卡，请重新起草一张。`)
  }
  return latest
}

/** `/handover cancel` 省略卡号时：取当前工作区最新卡，但必须属于本会话。 */
function resolveLatestCancelId(ctx, settings, agent) {
  const { session, cwd } = topLevel(agent)
  const dir = handoverDir(cwd, settings)
  const cards = scanCards(dir)
  const latest = cards.length > 0 ? cards[cards.length - 1] : null
  if (latest === null) {
    throw new Error('当前工作区还没有交接卡，没有可取消的草稿。')
  }
  let text
  try {
    text = readFileSync(join(dir, `${latest}.md`), 'utf8')
  } catch (error) {
    throw new Error(`读不到最新交接卡 ${latest}.md：${errorText(error)}`)
  }
  const card = parseCard(text)
  if (card === null) throw new Error(`最新交接卡 ${latest} 没有 YAML 头（--- ... ---）`)
  if (card.fields.from_session !== session.id) {
    throw new Error(`当前工作区的最新卡是 ${latest}，但它不是本会话的；不能从按钮取消，请写明要取消的卡号。`)
  }
  return latest
}

const delivering = new Set()

function blockedText(blockers, handoverId) {
  return '还不能确认/交付：旧会话还有没收尾的东西：\n'
    + blockers.map((item) => `- ${item}`).join('\n')
    + `\n等它们结束再试；如果用户明确同意不等了，请再输入 /handover confirm ${handoverId} --force（--force 只是放行，不会停掉它们）。`
}

/** 用户运行 /handover confirm 后的确认 + 交付（直接执行，不靠模型再调工具）。 */
export async function confirmAndDeliver(ctx, settings, agent, handoverId, options = {}) {
  const force = options?.force === true
  if (typeof handoverId !== 'string' || !HANDOVER_ID.test(handoverId)) {
    throw new Error('卡号要写成 H-YYYYMMDD-NN，例如 H-20261228-01')
  }
  const { session, cwd } = topLevel(agent)
  const dir = handoverDir(cwd, settings)
  const cardPath = join(dir, `${handoverId}.md`)
  let text
  try { text = readFileSync(cardPath, 'utf8') } catch (error) {
    throw new Error(`读不到交接卡 ${cardPath}：${errorText(error)}`)
  }
  const cards = scanCards(dir)
  const latest = cards.length > 0 ? cards[cards.length - 1] : null
  let checked = inspectCard({ text, handoverId, fromSessionId: session.id, latestId: latest })
  if (!checked.ok) throw new Error(`还不能交付：${checked.error}`)
  if (checked.kind === 'delivered') {
    const label = checked.fields.status === 'accepted' ? '已经接手' : '已经交付'
    return {
      ok: true,
      alreadyDelivered: true,
      handoverId,
      newSessionId: checked.toSessionId,
      message: `交接卡 ${handoverId} ${label}过，新会话是 ${checked.toSessionId}。没有再建第二个会话；请到侧栏点开它继续。`,
    }
  }
  if (delivering.has(cardPath)) throw new Error(`交接卡 ${handoverId} 正在交付中（另一次调用还没结束）；不要并发调用，等那次结果`)
  delivering.add(cardPath)
  try {
    let cardText = text
    let pending
    if (checked.kind === 'draft') {
      pending = await collectPendingWork(ctx, agent)
      if (pending.blockers.length > 0 && !force) throw new Error(blockedText(pending.blockers, handoverId))
      const hash = canonicalCardHash(cardText)
      cardText = updateCardHeader(cardText, {
        status: 'confirmed',
        confirm_source: 'command',
        confirmed_at: new Date().toISOString(),
        confirmed_hash: hash,
      })
      await writeFileAtomic(cardPath, cardText)
      refreshIndex(dir)
      checked = { ok: true, kind: 'confirmed', fields: parseCard(cardText).fields, toSessionId: null }
    } else {
      const hash = canonicalCardHash(cardText)
      if (hash !== checked.fields.confirmed_hash) {
        throw new Error('这张交接卡在确认之后被改过（内容哈希对不上），原确认已失效；请把卡改回原样，或重新起草一张卡后再 /handover confirm。')
      }
      pending = await collectPendingWork(ctx, agent)
      if (pending.blockers.length > 0 && !force) throw new Error(blockedText(pending.blockers, handoverId))
    }

    const resumed = checked.kind === 'confirmed' && typeof checked.toSessionId === 'string' && checked.toSessionId !== ''
    let createdNow = false
    let newSessionId
    let workspace
    let title
    const preset = session.header?.agentPreset ?? ''
    const createWithId = async (plannedId) => {
      workspace = workspaceFor(ctx, session.id)
      const request = workspace === undefined ? { cwd } : { workspaceId: workspace.id }
      if (preset !== '') request.agentPreset = preset
      request.sessionId = plannedId
      let created
      try {
        created = await ctx.sessionController.create(request)
      } catch (error) {
        throw new Error(`创建新会话失败：${errorText(error)}；卡头 to_session 仍留着预留 id ${plannedId}，重试 /handover confirm ${handoverId} 会先找这个 id 续接，找不到再用它补建，不会换 id 新建。`)
      }
      const actualId = created?.sessionId
      if (typeof actualId !== 'string' || actualId === '') {
        throw new Error(`sessionController.create 没有返回 sessionId；卡头 to_session 留着预留 id ${plannedId}，重试同一张卡会先找这个会话，找不到再补建。`)
      }
      newSessionId = actualId
      createdNow = true
      if (actualId !== plannedId) {
        try {
          cardText = updateCardHeader(cardText, { to_session: actualId })
          await writeFileAtomic(cardPath, cardText)
        } catch (error) {
          throw new Error(`新会话建出来了，但 DSH 用的是 ${actualId}，不是预留的 ${plannedId}；卡头没改成实际 id：${errorText(error)}。先别重试，请手动把卡头 to_session 改成 ${actualId}。`)
        }
      }
      try {
        return await resolveTargetAgent(ctx, newSessionId)
      } catch (error) {
        throw new Error(`新会话 ${newSessionId} 已建好并记在卡头 to_session，但${errorText(error)}；没有新建别的会话。修好后重试 /handover confirm ${handoverId} 会续接它。`)
      }
    }

    let target
    if (resumed) {
      newSessionId = checked.toSessionId
      try {
        target = await resolveTargetAgent(ctx, newSessionId)
      } catch (error) {
        if (error?.code === 'session/not-found') {
          target = await createWithId(newSessionId)
        } else {
          throw new Error(`新会话 ${newSessionId} 已经记在卡头 to_session，但${errorText(error)}；没有新建别的会话。先别把 to_session 改成别的 id；修好后重试 /handover confirm ${handoverId} 会再续接它。`)
        }
      }
    } else {
      newSessionId = `session-${randomUUID()}`
      try {
        cardText = updateCardHeader(cardText, { to_session: newSessionId })
        await writeFileAtomic(cardPath, cardText)
      } catch (error) {
        throw new Error(`还没建会话，但卡头 to_session（预留 id）没写成：${errorText(error)}。卡头仍是 confirmed、to_session 仍是 null，重试同一张卡即可。`)
      }
      target = await createWithId(newSessionId)
    }

    if (target === undefined || typeof target.followup !== 'function') {
      throw new Error(`新会话 ${newSessionId} 已经记在卡头 to_session，但拿不到能投首句的 Agent；没有新建别的会话。请把这个情况告诉用户。`)
    }

    let alreadyPrompted = false
    if (resumed) {
      const state = promptAlreadyDelivered(target.session, handoverId)
      if (state === undefined) {
        throw new Error(
          `新会话 ${newSessionId} 已存在，但读不到它的消息、没法确认首句是否已经投过。先别重复调用；`
          + `请到侧栏打开它看一眼：已经有「上下文续接」首句就把卡头 status 改成 delivered 并保留 to_session=${newSessionId}，否则再输入 /handover confirm ${handoverId}。`,
        )
      }
      alreadyPrompted = state
    }

    if (!alreadyPrompted && typeof ctx.sessionController.rename === 'function') {
      try {
        const accepted = await ctx.sessionController.rename({ sessionId: newSessionId, title: `交接 ${handoverId}` })
        if (typeof accepted?.title === 'string' && accepted.title !== '') title = accepted.title
      } catch (error) {
        ctx.logger?.warn?.('context-handover: 新会话改名失败（不影响交接）', error)
      }
    }

    if (!alreadyPrompted) {
      try {
        await target.followup(makeFirstMessage(handoverId, cardPath))
      } catch (error) {
        throw new Error(
          `新会话 ${newSessionId} 已建好，卡头已有 to_session（status 仍是 confirmed），但第一句没有投成功：${errorText(error)}。`
          + `再输入 /handover confirm ${handoverId} 会续接这个会话再投，不会新建会话。`,
        )
      }
    }

    // 新会话已经开始工作后，插件在它的 pre-step 里把 delivered 标成 accepted；先记下等谁接手。
    {
      const state = readState(dir)
      state.awaitingAccept[newSessionId] = handoverId
      try { writeState(dir, state) } catch (error) { ctx.logger?.warn?.('context-handover: 写 awaitingAccept 失败（不影响交接）', error) }
    }

    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    if (sessions === undefined || typeof sessions.flush !== 'function') {
      throw new Error(`新会话 ${newSessionId} 的首句已递进会话，但找不到会话存储的 flush 接口，没法确认已写盘；卡头保持 confirmed + to_session，重试同一条命令会先确认是否已投、不会重复投。`)
    }
    let flushed
    try {
      flushed = await sessions.flush(target.session)
    } catch (error) {
      throw new Error(`新会话 ${newSessionId} 的首句已递进会话，但写盘（flush）失败：${errorText(error)}；卡头保持 confirmed + to_session，稍后重试同一张卡会先确认是否已投、不会重复投。`)
    }
    if (flushed === false) {
      throw new Error(`新会话 ${newSessionId} 的首句已递进会话，但会话存储没有确认写盘（flush 返回 false）；卡头保持 confirmed + to_session，稍后重试同一张卡会先确认是否已投、不会重复投。`)
    }

    try {
      const latestText = readFileSync(cardPath, 'utf8')
      const latestCard = parseCard(latestText)
      const latestStatus = latestCard?.fields?.status
      const latestTo = latestCard?.fields?.to_session
      if ((latestStatus === 'accepted' || latestStatus === 'delivered') && latestTo === newSessionId) {
        cardText = latestText
      } else if (latestStatus === 'confirmed' && (latestTo === newSessionId || latestTo === '' || latestTo === 'null' || latestTo === undefined)) {
        cardText = updateCardHeader(latestText, { to_session: newSessionId, status: 'delivered' })
        await writeFileAtomic(cardPath, cardText)
      } else {
        throw new Error(`卡头现在是 status=${latestStatus ?? '（空）'}、to_session=${latestTo ?? '（空）'}，不是预期状态，没敢写`)
      }
    } catch (error) {
      throw new Error(
        `新会话 ${newSessionId} 已接手、首句已写盘，但收尾卡头状态没写成功：${errorText(error)}。`
        + `再输入 /handover confirm ${handoverId} 会先确认卡头，不会再投首句（已投过的会跳过）。`,
      )
    }

    refreshIndex(dir)
    // 工具结果/命令结果默认是折叠或小字；在旧会话末尾追加一条普通聊天气泡，保证一眼看见。
    // 追加失败只记日志，不影响已经完成的交付；已交付的卡重调时在前面就返回，不会重复加。
    try {
      if (typeof session.append === 'function') {
        session.append('user/message', makeOldSessionNotice(handoverId, newSessionId, title), { surfaceOp: 'append' })
      } else {
        ctx.logger?.warn?.('context-handover: 当前会话不支持追加消息，没能在旧会话里留“新会话已开”提示（不影响交接）')
      }
    } catch (error) {
      ctx.logger?.warn?.('context-handover: 旧会话里追加“新会话已开”提示失败（不影响交接）', error)
    }
    const label = typeof title === 'string' && title !== '' ? title : `交接 ${handoverId}`
    const where = createdNow
      ? (workspace === undefined ? '（没找到所属工作区，按当前目录新建）' : '（同工作区新建）')
      : '（续接之前建好的新会话）'
    const promptNote = alreadyPrompted ? '（之前已投过，没有重复投）' : ''
    return {
      ok: true,
      handoverId,
      newSessionId,
      cardPath,
      reused: !createdNow,
      message: `新会话已开：${label}（${newSessionId}${where}）。第一句已投${promptNote}。请到侧栏点开它继续；旧会话这一轮到此收尾，之后不用再在这里继续。`,
    }
  } finally {
    delivering.delete(cardPath)
  }
}

export async function cancelCard(ctx, settings, agent, handoverId) {
  if (typeof handoverId !== 'string' || !HANDOVER_ID.test(handoverId)) throw new Error('卡号要写成 H-YYYYMMDD-NN，例如 H-20261228-01')
  const { cwd } = topLevel(agent)
  const dir = handoverDir(cwd, settings)
  const cardPath = join(dir, `${handoverId}.md`)
  let text
  try { text = readFileSync(cardPath, 'utf8') } catch (error) { throw new Error(`读不到交接卡 ${cardPath}：${errorText(error)}`) }
  const card = parseCard(text)
  if (card === null) throw new Error('交接卡没有 YAML 头（--- ... ---）')
  const f = card.fields
  if (f.handover !== '2' || f.id !== handoverId) throw new Error(`这张卡不是交接模板 v2 的 ${handoverId}`)
  if (f.status === 'cancelled') return { ok: true, message: `交接卡 ${handoverId} 已经是取消状态。` }
  if (f.status === 'delivered' || f.status === 'accepted') {
    throw new Error(`交接卡 ${handoverId} 已经交付，不能取消；新会话是 ${f.to_session}。`)
  }
  const hasTo = typeof f.to_session === 'string' && f.to_session.trim() !== '' && f.to_session.trim() !== 'null'
  if (f.status === 'confirmed' && hasTo) {
    throw new Error(`交接卡 ${handoverId} 的交付已经开始（新会话 id 已预留 ${f.to_session}），不能取消；请输入 /handover confirm ${handoverId} 续接完成。`)
  }
  if (f.status !== 'draft' && f.status !== 'confirmed') throw new Error(`交接卡 ${handoverId} 的状态是 ${f.status ?? '（空）'}，不能取消。`)
  await writeFileAtomic(cardPath, updateCardHeader(text, { status: 'cancelled' }))
  refreshIndex(dir)
  return { ok: true, message: `已取消交接卡 ${handoverId}。` }
}

/**
 * 清理本工作区 `.dsh-handover/`：删掉已收尾（accepted/cancelled）的旧卡和 state.json。
 * 没带 confirm 只预览；还有进行中的交接（draft/confirmed/delivered 或等待接手、
 * 正在交付中）时拒绝。删 state.json 会一并清掉自定义提醒数值和暂停记录。
 */
export async function cleanHandoverDir(ctx, settings, agent, options = {}) {
  const confirm = options?.confirm === true
  const { cwd } = topLevel(agent)
  const dir = handoverDir(cwd, settings)
  const cards = scanCards(dir)
  const inProgress = []
  const removable = []
  for (const id of cards) {
    const cardPath = join(dir, `${id}.md`)
    if (delivering.has(cardPath)) {
      inProgress.push(`${id}（正在交付中）`)
      continue
    }
    let text
    try { text = readFileSync(cardPath, 'utf8') } catch (error) {
      throw new Error(`读不到交接卡 ${id}.md：${errorText(error)}；没敢清理`)
    }
    const card = parseCard(text)
    if (card === null) throw new Error(`交接卡 ${id}.md 没有 YAML 头，没敢清理`)
    const status = card.fields.status
    if (status === 'accepted' || status === 'cancelled') removable.push(id)
    else inProgress.push(`${id}（${status ?? '状态为空'}）`)
  }
  const hasState = existsSync(statePathFor(dir))
  const state = hasState ? readState(dir) : defaultState()
  const awaiting = Object.entries(state.awaitingAccept ?? {})
  if (awaiting.length > 0) {
    inProgress.push(`等待接手（${awaiting.map(([sessionId, cardId]) => `${cardId}→${sessionId}`).join('、')}）`)
  }
  if (inProgress.length > 0) {
    throw new Error(`还不能清理：还有进行中的交接：${inProgress.join('、')}。先完成或取消它再清理。`)
  }
  if (!confirm) {
    if (removable.length === 0 && !hasState) return { ok: true, message: '没有需要清理的交接记录。' }
    const parts = []
    if (removable.length > 0) parts.push(`${removable.length} 张旧卡（${removable.join('、')}）`)
    if (hasState) parts.push('state.json（自定义提醒数值恢复默认、暂停记录清空）')
    return { ok: true, message: `将清理本工作区 ${settings.dir}/：${parts.join('；')}。确认请再输入 /handover clean --yes，或点面板里的「确认清理」。` }
  }
  const failed = []
  for (const id of removable) {
    try { unlinkSync(join(dir, `${id}.md`)) } catch (error) { failed.push(`${id}（${errorText(error)}）`) }
  }
  if (failed.length > 0) {
    throw new Error(`有 ${failed.length} 张旧卡没删掉：${failed.join('、')}。state.json 没动；关掉占用它的程序后再输入 /handover clean --yes 重试。`)
  }
  if (hasState) {
    try { unlinkSync(statePathFor(dir)) } catch (error) {
      throw new Error(`旧卡已删，但 state.json 没删掉：${errorText(error)}；稍后再输入 /handover clean --yes 重试。`)
    }
  }
  try { rmdirSync(dir) } catch {}
  const done = []
  if (removable.length > 0) done.push(`删了 ${removable.length} 张旧卡（${removable.join('、')}）`)
  if (hasState) done.push('删了 state.json（自定义提醒数值恢复默认、暂停记录清空）')
  return { ok: true, message: `已清理 ${settings.dir}/：${done.length > 0 ? done.join('；') : '没有需要清理的东西'}。` }
}

export async function deferSession(ctx, settings, agent) {
  const { session, cwd } = topLevel(agent)
  const dir = handoverDir(cwd, settings)
  const state = readState(dir)
  state.deferred[session.id] = true
  writeState(dir, state)
  return { ok: true, message: '已暂停本会话的交接提醒（不改动已记录的用量档位，也不改卡）。要恢复请点「恢复提醒」，或输入 /handover resume。' }
}

export async function resumeSession(ctx, settings, agent, runtime) {
  const { session, cwd } = topLevel(agent)
  const dir = handoverDir(cwd, settings)
  const state = readState(dir)
  delete state.deferred[session.id]
  writeState(dir, state)
  let message = '已恢复本会话的交接提醒。'
  let reading
  try { reading = ctx.tokenMeter?.contextPressure?.(session) } catch {}
  const pressure = reading?.pressureTokens
  const window = windowFor(reading, settings)
  if (typeof pressure === 'number' && Number.isFinite(pressure) && window !== null) {
    const thresholds = thresholdsFor(window, settings, effectiveThresholdPercents(state).values)
    const band = bandOf(pressure, thresholds)
    if (band >= 1) runtime?.announced?.set(session, band)
    if (band >= 2) runtime?.justResumed?.add(session)
    if (band >= 3) {
      message = `已恢复提醒。当前约 ${wan(pressure)}，已到交接线（交接线 ${wan(thresholds.handoverAt)}）。要现在起草交接卡，或点「现在交接」吗？`
        + (settings.preset === 'code' ? '（大活档：到任务边界再交接，对模型说“现在起草交接卡”即可。）' : '')
    } else if (band === 2) {
      message = `已恢复提醒。当前约 ${wan(pressure)} / 交接线 ${wan(thresholds.handoverAt)}。`
    } else if (band === 1) {
      message = `已恢复提醒。当前约 ${wan(pressure)}；可以开始想收尾了。`
    }
  }
  return { ok: true, message }
}

/* ------------------------------ 命令入口 ------------------------------ */

export async function handleHandoverCommand(ctx, settings, invocation, runtime) {
  const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : ''
  const parts = raw === '' ? [] : raw.split(/\s+/)
  const verb = (parts[0] ?? '').toLowerCase()
  const usage = '用法：/handover confirm [卡号] [--force]｜/handover defer｜/handover resume｜/handover cancel [卡号]｜/handover clean [--yes]（confirm 和 cancel 省略卡号时用当前工作区最新卡；clean 不带 --yes 只预览）'
  try {
    const agent = invocation.agent
    if (verb === 'confirm') {
      let id
      let force = false
      if (parts.length > 1) {
        if (parts[1] === '--force') {
          if (parts.length !== 2) return { kind: 'error', text: usage }
          force = true
        } else {
          id = parts[1]
          if (parts.length > 3 || (parts.length === 3 && parts[2] !== '--force')) return { kind: 'error', text: usage }
          force = parts[2] === '--force'
        }
      }
      if (id === undefined) id = resolveLatestConfirmId(ctx, settings, agent)
      const result = await confirmAndDeliver(ctx, settings, agent, id, { force })
      return { kind: 'success', text: result.message }
    }
    if (verb === 'defer') {
      if (parts.length > 1) return { kind: 'error', text: usage }
      const result = await deferSession(ctx, settings, agent)
      return { kind: 'success', text: result.message }
    }
    if (verb === 'resume') {
      if (parts.length > 1) return { kind: 'error', text: usage }
      const result = await resumeSession(ctx, settings, agent, runtime)
      return { kind: 'success', text: result.message }
    }
    if (verb === 'cancel') {
      if (parts.length > 2) return { kind: 'error', text: usage }
      const id = parts[1] ?? resolveLatestCancelId(ctx, settings, agent)
      const result = await cancelCard(ctx, settings, agent, id)
      return { kind: 'success', text: result.message }
    }
    if (verb === 'clean') {
      if (parts.length > 2 || (parts.length === 2 && parts[1] !== '--yes')) return { kind: 'error', text: usage }
      const result = await cleanHandoverDir(ctx, settings, agent, { confirm: parts[1] === '--yes' })
      return { kind: 'success', text: result.message }
    }
    return { kind: 'error', text: usage }
  } catch (error) {
    return { kind: 'error', text: errorText(error) }
  }
}

/** 新会话开始第一步时，把卡头从 confirmed/delivered 自动标成 accepted。 */
export function tryMarkAccepted(ctx, dir, session) {
  const sessionId = session?.id
  if (typeof sessionId !== 'string') return false
  const state = readState(dir)
  const cardId = state.awaitingAccept?.[sessionId]
  if (typeof cardId !== 'string') return false
  const cardPath = join(dir, `${cardId}.md`)
  try {
    const text = readFileSync(cardPath, 'utf8')
    const card = parseCard(text)
    if (card === null) return false
    const f = card.fields
    if (f.to_session !== sessionId) return false
    if (f.status === 'delivered' || f.status === 'confirmed') {
      writeFileAtomicSync(cardPath, updateCardHeader(text, { status: 'accepted' }))
    } else if (f.status !== 'accepted') {
      return false
    }
    delete state.awaitingAccept[sessionId]
    writeState(dir, state)
    return true
  } catch (error) {
    ctx.logger?.warn?.('context-handover: 自动标记 accepted 失败（不影响对话）', error)
    return false
  }
}

/* ------------------------------ 自定义档位界面接口 ------------------------------ */

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function readBoundedBody(req, maxBytes = 8 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maxBytes) {
      if (typeof req.resume === 'function') req.resume()
      return null
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Owner-only settings route used by the Client dock. Only reads/writes the
 * current workspace's .dsh-handover/state.json; never touches cards or commands.
 */
export async function handleSettingsRequest(ctx, settings, req, res, peer) {
  if (peer?.principal?.kind !== 'owner') {
    sendJson(res, 403, { ok: false, error: '只有本机所有者可以修改交接档位。' })
    return
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST')
    res.statusCode = 405
    res.end()
    return
  }
  const url = new URL(String(req.url ?? '/'), 'http://context-handover.invalid')
  const sessionId = url.searchParams.get('sessionId')
  const agent = typeof sessionId === 'string' && sessionId !== ''
    ? ctx.agents?.get?.(sessionId)
    : undefined
  const cwd = agent?.session?.header?.cwd
  if (typeof cwd !== 'string' || cwd === '') {
    sendJson(res, 404, { ok: false, error: '当前会话不可用，刷新页面后再试。' })
    return
  }
  const dir = handoverDir(cwd, settings)
  const state = existsSync(dir) ? readState(dir) : defaultState()

  if (req.method === 'GET') {
    const effective = effectiveThresholdPercents(state)
    sendJson(res, 200, {
      ok: true,
      thresholds: effective.values,
      custom: effective.custom,
      autoJump: state.autoJump === true,
      defaults: DEFAULT_THRESHOLD_PERCENTS,
      limits: THRESHOLD_LIMITS,
    })
    return
  }

  const essence = String(req.headers?.['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase()
  if (essence !== 'application/json') {
    sendJson(res, 415, { ok: false, error: '请求格式不对，需要 JSON。' })
    return
  }
  let text
  try {
    text = await readBoundedBody(req)
  } catch {
    sendJson(res, 400, { ok: false, error: '请求内容读不出来。' })
    return
  }
  if (text === null) {
    sendJson(res, 413, { ok: false, error: '请求内容太大了。' })
    return
  }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    sendJson(res, 400, { ok: false, error: '请求内容不是有效的 JSON。' })
    return
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(res, 400, { ok: false, error: '没有收到要保存的数值。' })
    return
  }
  let changed = false
  if (body.reset === true) {
    state.customThresholds = null
    changed = true
  } else if (Object.hasOwn(body, 'thresholds')) {
    const checked = validateThresholdPercents(body.thresholds)
    if (!checked.ok) {
      sendJson(res, 400, { ok: false, error: checked.error })
      return
    }
    state.customThresholds = checked.value
    changed = true
  }
  if (Object.hasOwn(body, 'autoJump')) {
    if (typeof body.autoJump !== 'boolean') {
      sendJson(res, 400, { ok: false, error: '自动跳窗只能是开或关。' })
      return
    }
    state.autoJump = body.autoJump
    changed = true
  }
  if (!changed) {
    sendJson(res, 400, { ok: false, error: '没有收到要保存的数值。' })
    return
  }
  try {
    writeState(dir, state)
  } catch (error) {
    sendJson(res, 500, { ok: false, error: `保存失败：${errorText(error)}` })
    return
  }
  const effective = effectiveThresholdPercents(state)
  sendJson(res, 200, {
    ok: true,
    thresholds: effective.values,
    custom: effective.custom,
    autoJump: state.autoJump === true,
    defaults: DEFAULT_THRESHOLD_PERCENTS,
    limits: THRESHOLD_LIMITS,
  })
}

export function apply(ctx, rawConfig = {}) {
  const settings = resolveSettings(rawConfig)
  if (!settings.enabled) return
  const runtime = { announced: new WeakMap(), justResumed: new WeakSet() }

  const registerCommand = () => ctx.commands.register({
    name: 'handover',
    description: '上下文续接：确认并交付、暂停/恢复提醒、取消交接卡、清理旧交接记录（用户命令，不经模型；confirm 和 cancel 省略卡号时用当前工作区最新卡；clean 默认只预览）',
    input: { hint: 'confirm [卡号] [--force] | defer | resume | cancel [卡号] | clean [--yes]' },
    handler: (invocation) => handleHandoverCommand(ctx, settings, invocation, runtime),
  })
  if (typeof ctx.effect === 'function') ctx.effect(registerCommand)
  else registerCommand()

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scope) => {
      scope.effect(() => scope.webServer.register({
        kind: 'exact',
        auth: 'required',
        path: SETTINGS_ROUTE,
        handler: (req, res, peer) => handleSettingsRequest(ctx, settings, req, res, peer),
      }), 'context-handover: settings route')
    })
  }

  ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
    const decision = await next()
    if (decision?.kind !== 'enter' || signal?.aborted) return decision
    const session = agent?.session
    if (session === undefined || session === null) return decision
    const header = session.header ?? {}
    if (header.origin === 'subagent' || header.origin === 'side') return decision
    const cwd = header.cwd
    if (typeof cwd !== 'string' || cwd === '') return decision
    const dir = handoverDir(cwd, settings)
    if (existsSync(dir)) {
      tryMarkAccepted(ctx, dir, session)
    }
    const state = existsSync(dir) ? readState(dir) : defaultState()

    let reading
    try {
      reading = ctx.tokenMeter.contextPressure(session)
    } catch (error) {
      ctx.logger?.warn?.('context-handover: 读不到上下文用量，这一步不提醒', error)
      return decision
    }
    const pressure = reading?.pressureTokens
    if (typeof pressure !== 'number' || !Number.isFinite(pressure)) return decision
    const window = windowFor(reading, settings)
    if (window === null) return decision
    const thresholds = thresholdsFor(window, settings, effectiveThresholdPercents(state).values)
    const band = bandOf(pressure, thresholds)
    let previous = runtime.announced.get(session)
    if (previous === undefined) {
      previous = 0
      runtime.announced.set(session, 0)
    }
    if (band < previous) {
      runtime.announced.set(session, band)
      previous = band
    }
    if (state.deferred?.[session.id] === true) return decision

    let text = ''
    if (band > previous) {
      runtime.announced.set(session, band)
      runtime.justResumed.delete(session)
      text = crossingText(band, pressure, thresholds, settings)
    } else if (step === 1 && band >= 2) {
      if (runtime.justResumed.has(session)) runtime.justResumed.delete(session)
      else text = standingText(band, pressure, thresholds, settings)
    }
    if (text === '') return decision
    return { ...decision, messages: [...decision.messages, makeMeterNotice(text)] }
  }, { prepend: true })
}
