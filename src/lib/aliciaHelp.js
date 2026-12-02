// Lo que Alicia puede ver de la app y cómo se aplican los cambios que propone. Aquí no se publica ni se borra nada.
import { PLATFORMS, STORY_MAX_SECONDS, hasStory, postTargets } from './formats.js'
import { composeCaption, normalizeTags, initialSheet, withContact } from './postSheet.js'
import { dayString, timeString, slotTime, isPast } from './aliciaPlan.js'
import { scheduledInMonth } from './plans.js'
import { t } from './i18n.jsx'

/** El editor abierto se anuncia aquí: { snapshot(), image(), apply(valores), prepare() }. null si no está en pantalla. */
export const editorBridge = { current: null }

/** Estados en los que se puede cambiar una publicación guardada. */
export const EDITABLE = ['draft', 'scheduled', 'failed']
const MAX_PENDING = 25 // una semana con varias publicaciones al día tiene que caber entera
const MAX_PUBLISHED = 15

export const toWhen = (ts) => `${dayString(new Date(ts))}T${timeString(new Date(ts))}`

/**
 * Resumen de la app para la IA. La referencia de cada publicación guardada sale de su número (#3 es «p3»);
 * `refs` permite volver de la referencia al id. Las de `onScreen` (ids) y las de `numbers` van siempre, por antiguas
 * que sean.
 */
export function appContext({ page, posts, accounts, editor, onScreen = [], numbers = [], app = {} }) {
  const byDate = (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
  const shown = new Set(onScreen)
  const pinned = (p) => shown.has(p.id) || numbers.includes(p.num)
  // Primero las que se están nombrando o viendo; el resto completa el cupo
  const pickSome = (list, max) => [...list.filter(pinned), ...list.filter((p) => !pinned(p))].slice(0, max)
  // Las programadas van antes que los borradores: por antiguas que sean, son las que están por salir
  const queued = (p) => (p.status === 'scheduled' ? 1 : 0)
  const waiting = posts.filter((p) => p.status !== 'published' && p.id !== editor?.id)
  const pending = pickSome(waiting.sort((a, b) => queued(b) - queued(a) || byDate(a, b)), MAX_PENDING)
  const published = pickSome(posts.filter((p) => p.status === 'published').sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0)), MAX_PUBLISHED)
  const refs = {}
  const list = [...pending, ...published].map((p, i) => {
    const ref = p.num ? 'p' + p.num : 's' + (i + 1)
    refs[ref] = p.id
    const sheet = initialSheet(p.sheet, p.caption)
    const at = p.status === 'published' ? p.publishedAt : p.scheduledAt
    const errors = Object.entries(p.results || {}).filter(([, r]) => !r.ok).map(([network, r]) => `${network}: ${r.error}`)
    // De lo ya publicado no se puede cambiar nada: basta con el comienzo
    const short = p.status === 'published'
    const music = p.igMusic?.title ? `${p.igMusic.title}${p.igMusic.artist ? ' · ' + p.igMusic.artist : ''}${p.igMusic.off ? ' (apagada: sale con el sonido original)' : ''}` : ''
    const links = Object.entries(p.results || {}).filter(([, r]) => r.ok && r.permalink).map(([network, r]) => `${network}: ${r.permalink}`)
    return {
      ref, numero: p.num || null, enPantalla: shown.has(p.id), status: p.status, type: p.mediaType === 'video' ? 'video' : 'image', when: at ? toWhen(at) : '', networks: p.platforms, historia: hasStory(p),
      title: sheet.title, description: short ? sheet.description.slice(0, 160) : sheet.description, tags: sheet.tags, errors,
      musica: music, formatos: p.platforms.includes('instagram') ? postTargets(p, 'instagram') : [p.format],
      creada: p.createdAt ? toWhen(p.createdAt) : '', autor: p.author?.name || '', publicadaPor: p.publishedBy?.name || '', enlaces: links,
      programadaDesdeServidor: p.status === 'scheduled' ? 'se envía sola a su hora, aunque la app esté cerrada (Instagram, Facebook y TikTok)' : undefined,
    }
  })
  const connected = Object.keys(accounts).map((id) => id + (accounts[id].username ? ' @' + String(accounts[id].username).replace(/^@/, '') : '') + (accounts[id].real ? '' : ' (demo)'))
  const open = editor ? { ...editor, id: undefined, numero: posts.find((p) => p.id === editor.id)?.num || null } : null
  // La IA se equivoca al contar la lista (y «posts» puede venir recortada): los totales van ya calculados
  const count = (status) => posts.filter((p) => p.status === status).length
  const totales = { nota: 'Cuenta exacta de todas las publicaciones guardadas. Para decir cuántas hay usa estos números, no cuentes "posts".', programadas: count('scheduled'), borradores: count('draft'), publicadas: count('published'), fallidas: count('failed') }
  return { refs, context: { page, app, totales, connected, editor: open, posts: list } } // si hay que recortar, que no sea el editor
}

/** Por qué no puede salir en historias, o null si puede. */
export function storyError({ platforms, mediaType, seconds }) {
  if (!platforms.includes('instagram')) return t('Las historias solo se publican en Instagram, y esta publicación no la incluye.')
  if (mediaType === 'video' && seconds > STORY_MAX_SECONDS + 0.5) return t('El video dura más de {n} segundos: Instagram no lo admite en historias.', { n: STORY_MAX_SECONDS })
  return null
}

/**
 * Calcula cómo queda una publicación con los cambios pedidos (los campos vacíos no se tocan).
 * `base`: { sheet, platforms, when: 'AAAA-MM-DDTHH:MM', mediaType, story, seconds }. Devuelve { next } o { error }.
 */
export function planEdit(base, values, access) {
  const sheet = { ...base.sheet }
  if (values.title) sheet.title = values.title
  if (values.description) sheet.description = withContact(values.description)
  if (values.tags) sheet.tags = normalizeTags(values.tags)
  let platforms = base.platforms
  if (values.networks?.length) {
    platforms = values.networks.filter((p) => PLATFORMS[p] && access.limits.platforms.includes(p) && !(p === 'youtube' && base.mediaType !== 'video'))
    if (!platforms.length) return { error: t('Esas redes no están disponibles para esta publicación.') }
  }
  let when = base.when
  if (values.date || values.time) {
    const date = values.date || base.when.slice(0, 10)
    const time = values.time || base.when.slice(11, 16)
    if (!Number.isFinite(slotTime(date, time))) return { error: t('No entendí las fechas. Dime los días de otra forma.') }
    if (isPast(date, time)) return { error: t('Esa hora ya pasó: cámbiala para poder programarla.') }
    when = `${date}T${time}`
  }
  let story = base.story
  if (values.story === 'on' || values.story === 'off') {
    story = values.story === 'on'
    const error = story ? storyError({ platforms, mediaType: base.mediaType, seconds: base.seconds }) : null
    if (error) return { error }
  }
  const maxLen = Math.min(...(platforms.length ? platforms : ['instagram']).map((p) => PLATFORMS[p].limit))
  if (composeCaption(sheet).length > maxLen) return { error: t('El texto supera el límite de {n} caracteres', { n: maxLen }) }
  return { next: { sheet, platforms, when, story } }
}

/** Aplica los cambios a una publicación guardada. Devuelve { post } o { error }. */
export function editSavedPost(post, values, { access, accounts, posts }) {
  if (!EDITABLE.includes(post.status)) return { error: t('Esa publicación ya no se puede cambiar.') }
  const scheduledAt = post.scheduledAt || Date.now() + 3600e3
  const r = planEdit({ sheet: initialSheet(post.sheet, post.caption), platforms: post.platforms, when: toWhen(scheduledAt), mediaType: post.mediaType, story: post.story, seconds: post.video?.duration }, values, access)
  if (r.error) return r
  const { sheet, platforms, when, story } = r.next
  const moved = !!(values.date || values.time)
  const at = moved ? new Date(when).getTime() : post.scheduledAt
  if (post.status === 'scheduled') {
    const missing = platforms.filter((p) => !accounts[p])
    if (missing.length) return { error: t('Conecta primero: {p}', { p: missing.map((p) => PLATFORMS[p].name).join(', ') }) }
    if (moved && scheduledInMonth(posts, at, post.id) >= access.limits.scheduledPerMonth) return { error: t('Tu plan no permite programar más publicaciones ese mes.') }
  }
  return { post: { ...post, sheet, caption: composeCaption(sheet), platforms, scheduledAt: at, story } }
}
