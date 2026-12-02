/**
 * Capa de integración con redes sociales.
 *
 * Conexión y publicación REALES a través de la Edge Function `social` de Supabase
 * (Instagram, Facebook y Gmail). Los tokens nunca llegan al navegador.
 * Las redes que el servidor aún no tiene configuradas funcionan en MODO DEMO (simulado).
 */
import { t, getLang } from './i18n.jsx'
import { loadVideo, videoBytes } from './mediaStore.js'
import { designFormats, getFormat, postTargets } from './formats.js'
import { renderToDataURL } from './render.js'
import { makePhotoReel, reelFrame } from './photoReel.js'
import { supabase } from './supabase.js'
import { activeMusic } from './audioMix.js'
import { ensureAudioTrack } from './silentAudio.js'
import { workspaceId } from './workspace.js'
import { logAI, isLimitMsg } from './aiUsage.js'

const env = import.meta.env

/** Llama a la Edge Function `social` y devuelve el JSON (lanza Error con el mensaje del servidor). */
export async function socialCall(action, body = {}) {
  const { data, error } = await supabase.functions.invoke('social', { body: { action, ...body } })
  if (error) {
    let msg = error.message, answered = false
    try { const j = await error.context?.json?.(); if (j?.error) { msg = j.error; answered = true } } catch { /* ignore */ }
    const e = new Error(msg)
    e.network = !answered // se cortó la conexión: no se sabe qué hizo el servidor
    throw e
  }
  if (data?.error) throw new Error(data.error)
  return data
}

// ---- Confirmar envíos cuando se pierde la conexión ----
// En el teléfono una petición puede quedarse colgada sin dar error: ninguna espera es indefinida
const UPLOAD_MS = 180000
const PUBLISH_MS = 160000 // algo más que el tiempo máximo del servidor
function withTimeout(promise, ms, message, network = false) {
  let timer
  const limit = new Promise((_, rej) => { timer = setTimeout(() => { const e = new Error(message); e.network = network; rej(e) }, ms) })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}
const NET_ERROR = /failed to send a request|relay error|non-2xx/i // fallos guardados antes de marcarse como `unconfirmed`
const unsure = (r) => Boolean(r && !r.ok && (r.unconfirmed || NET_ERROR.test(r.error || '')))
const sleep = (ms) => new Promise((res) => setTimeout(res, ms))
const jobStatus = (post, platform, format) => withTimeout(socialCall('publish-status', { postId: post.id, platform, format }), 15000, 'timeout', true)

/** Busca la publicación en el perfil de Instagram (las historias no aparecen en esa lista). */
async function findOnProfile(post, platform, format) {
  if (platform !== 'instagram' || format === 'ig-story' || !post.caption) return null
  const v = await socialCall('verify', { caption: post.caption, since: post.createdAt }).catch(() => null)
  return v?.found ? { id: v.id, permalink: v.permalink, at: v.at } : null
}

/** { id, permalink, at } si consta que ese envío salió; null si no se puede asegurar. */
async function confirmSent(post, platform, format) {
  const s = await jobStatus(post, platform, format).catch(() => null)
  if (s?.state === 'done') return { ...s.result, at: s.at }
  return findOnProfile(post, platform, format)
}

/** Espera el resultado de un envío que el servidor sigue procesando (hasta unos 4 minutos). */
async function waitForResult(post, platform, format) {
  let missing = 0
  for (let i = 0; i < 60 && missing < 5; i++) {
    await sleep(4000)
    const s = await jobStatus(post, platform, format).catch(() => null)
    if (!s) continue // todavía sin conexión
    if (s.state === 'done') return { ...s.result, at: s.at }
    if (s.state === 'error') throw new Error(s.error || 'Error')
    if (s.state === 'stale') break
    missing = s.state === 'none' ? missing + 1 : 0
  }
  const found = await findOnProfile(post, platform, format)
  if (found) return found
  const e = new Error(missing >= 5
    ? t('El envío no llegó al servidor. Revisa tu conexión e inténtalo de nuevo.')
    : t('Se perdió la conexión y no se pudo confirmar. Mira en la red si se publicó antes de reintentar.'))
  e.unconfirmed = true
  throw e
}

const needsCheck = (r) => !r || unsure(r)
/** Publicaciones que pueden haber salido aunque figuren como fallidas o «publicando…» */
export const mayBePublished = (post) => (post.status === 'failed' || post.status === 'publishing')
  && (!post.results || Object.values(post.results).some(unsure))

/** Comprueba en el servidor qué pasó. Devuelve { results, allOk, publishedAt } o null si no hay novedades. */
export async function reconcilePost(post) {
  const results = { ...(post.results || {}) }
  let changed = false, publishedAt = 0
  for (const p of post.platforms || []) {
    const prev = results[p]
    if (prev?.ok || (post.status === 'failed' && post.results && !needsCheck(prev))) continue
    const targets = postTargets(post, p)
    const done = [...(prev?.done || [])]
    let main = null
    for (const fid of targets) {
      if (done.includes(fid)) continue
      const r = await confirmSent(post, p, fid)
      if (!r) continue
      done.push(fid); changed = true; publishedAt = Math.max(publishedAt, r.at || 0)
      if (!main || fid !== 'ig-story') main = { permalink: r.permalink, mediaId: r.id }
    }
    if (targets.every((f) => done.includes(f))) results[p] = { ok: true, done, permalink: prev?.permalink, mediaId: prev?.mediaId, ...main }
    else if (prev) results[p] = { ...prev, done, ...main }
  }
  if (!changed) return null
  const allOk = (post.platforms || []).every((p) => results[p]?.ok)
  return { results, allOk, publishedAt: publishedAt || Date.now() }
}

/** { configured: {instagram, facebook, email}, accounts: [...] } o null si el servidor no responde. */
export const fetchSocial = () => socialCall('list').catch(() => null)

const POPUP = 'gz_oauth'
const oauthChannel = () => (typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('gz_oauth'))
const isPopup = () => window.name === POPUP

/** Abre el login de la red en una ventana aparte para no perder la app; si el navegador la bloquea, redirige esta pestaña. */
export async function startRealOAuth(platform) {
  // Se abre en el mismo gesto del clic (si no, el navegador la bloquea) y se rellena cuando el servidor responde
  const w = 520, h = 720
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2))
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2))
  const win = window.open('about:blank', POPUP, `popup=yes,width=${w},height=${h},left=${left},top=${top}`)
  try {
    const { url, state } = await socialCall('auth-url', { platform, redirectUri: window.location.origin + '/' })
    // localStorage (no sessionStorage) para que la ventana emergente pueda validar el estado
    localStorage.setItem('gz_oauth_state', state)
    if (win && !win.closed) { win.location.href = url; win.focus() } else window.location.href = url
  } catch (e) {
    win?.close()
    throw e
  }
}

/** Si volvemos de OAuth con ?code=, lo canjeamos en el servidor. En la ventana emergente avisa a la app y se cierra. */
export async function handleOAuthCallback() {
  const q = new URLSearchParams(window.location.search)
  const code = q.get('code'), state = q.get('state')
  const popup = isPopup()
  const done = (msg) => {
    if (!popup) return
    const ch = oauthChannel()
    ch?.postMessage(msg)
    setTimeout(() => { ch?.close(); window.close() }, 300)
  }
  if (popup && q.get('error') && !code) { // el usuario canceló o la red rechazó la autorización
    localStorage.removeItem('gz_oauth_state')
    done({ error: q.get('error_description') || q.get('error') })
    return null
  }
  if (!code || !state) return null
  if (state !== (localStorage.getItem('gz_oauth_state') || sessionStorage.getItem('gz_oauth_state'))) return null
  localStorage.removeItem('gz_oauth_state'); sessionStorage.removeItem('gz_oauth_state')
  window.history.replaceState({}, '', '/' + window.location.hash)
  try {
    const data = await socialCall('callback', { code, state, redirectUri: window.location.origin + '/' })
    const r = { real: true, ...data }
    if (popup) { done({ ok: true, ...r }); return null } // la app original recibe el resultado
    return r
  } catch (e) {
    if (popup) { done({ error: e.message }); return null }
    throw e
  }
}

/** La app original escucha el resultado que envía la ventana emergente. Devuelve la función para dejar de escuchar. */
export function onOAuthResult(cb) {
  const ch = oauthChannel()
  if (!ch) return () => {}
  ch.onmessage = (ev) => cb(ev.data || {})
  return () => ch.close()
}

/** Sube la imagen/video a Storage (bucket público) para que Instagram/Facebook puedan descargarlos. */
async function uploadMedia(post, kind, src = post.image, tag = '', sink = null, dir = '') {
  const ws = await workspaceId()
  if (!ws) throw new Error(t('Inicia sesión para continuar'))
  let blob, ext
  if (kind === 'video') {
    blob = src instanceof Blob ? src : await loadVideo(post.id) // `src` Blob: el Reel hecho desde una foto
    if (!blob) throw new Error(t('No se encontró el video guardado'))
    ext = ((blob.type || 'video/mp4').split('/')[1] || 'mp4').replace('quicktime', 'mov')
  } else {
    blob = await (await fetch(src)).blob()
    ext = blob.type === 'image/png' ? 'png' : 'jpg'
  }
  const path = `${ws}/${dir}${post.id}${tag}-${Date.now()}.${ext}`
  // El video se envía como bytes: como Blob, Safari en iPhone puede subirlo vacío
  const body = kind === 'video' ? await videoBytes(blob) : blob
  const { error } = await withTimeout(
    supabase.storage.from('post-media').upload(path, body, { contentType: blob.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'), upsert: true }),
    UPLOAD_MS, t('La subida del archivo se quedó detenida. Revisa tu conexión e inténtalo de nuevo.'))
  if (error) throw new Error(/exceeded the maximum/i.test(error.message) ? t('El video pesa demasiado para subirlo (máximo 50 MB). Recórtalo en el editor o comprímelo.') : error.message)
  sink?.push(path)
  return supabase.storage.from('post-media').getPublicUrl(path).data.publicUrl
}

/** Huella de lo que hace falta preparar: si no cambia, lo ya subido sigue valiendo. */
const prepSig = (post) => JSON.stringify([
  post.image?.length, post.image?.slice(-48), post.platforms, post.format, post.story, post.mediaType,
  post.design ? designFormats(post.design) : null, activeMusic(post)?.id || null,
])

/**
 * Programar para que el servidor publique con la app cerrada: el servidor no puede dibujar el diseño ni crear el video
 * de una foto con música, así que aquí se dejan listos en Storage (carpeta `sched/`) y sus enlaces van en `post.prepared`.
 * Devuelve el nuevo `prepared`, o null si no hay nada que hacer (ya estaba al día o no aplica).
 */
export async function prepareScheduled(post) {
  if (post.status !== 'scheduled' || post.mediaType === 'video') return null // el video lo sube pushVideo
  if (!post.platforms?.some((p) => ['instagram', 'facebook', 'tiktok'].includes(p)) || !post.image) return null
  const sig = prepSig(post)
  if (post.prepared?.sig === sig) return null
  const ws = await workspaceId()
  if (!ws) return null
  const paths = []
  const prepared = { sig, paths }
  const music = activeMusic(post)
  for (const p of post.platforms) {
    for (const fid of postTargets(post, p)) {
      const reel = p === 'instagram' && fid !== 'ig-story' && !!music
      const key = reel ? 'reel-' + fid : fid
      if (prepared[key]) continue
      if (reel) {
        const src = post.design ? await renderToDataURL({ ...post.design, format: fid }, 'image/jpeg', 0.95, 1080) : post.image
        prepared[key] = await uploadMedia(post, 'video', await makePhotoReel(src), '-' + key, paths, 'sched/')
      } else {
        const framed = fid === 'ig-story' && fid !== post.format && !(post.design && designFormats(post.design).includes(fid))
        const src = framed ? (await reelFrame(post.image)).toDataURL('image/jpeg', 0.92)
          : fid === post.format || !post.design ? post.image : await renderToDataURL({ ...post.design, format: fid })
        prepared[key] = await uploadMedia(post, 'image', src, '-' + key, paths, 'sched/')
      }
    }
  }
  // Lo preparado antes (y ya sin uso) se borra
  if (post.prepared?.paths?.length) supabase.storage.from('post-media').remove(post.prepared.paths).catch(() => {})
  return prepared
}

export async function publishPost(post, accounts, { onWaiting } = {}) {
  const results = {}
  const media = {} // se sube una sola vez por publicación (video) o por formato (imagen)
  const isVideo = post.mediaType === 'video'
  const videoPaths = [] // copias temporales del video en Storage: se borran al terminar para no llenar el almacenamiento
  const imageUrl = async (fid) => {
    if (media[fid]) return media[fid]
    // La historia agregada aparte es el post completo centrado en 9:16: así no se desarma la composición
    const framed = fid === 'ig-story' && fid !== post.format && !(post.design && designFormats(post.design).includes(fid))
    // la imagen guardada corresponde al formato visible; los demás se renderizan desde el mismo diseño
    const src = framed ? (await reelFrame(post.image)).toDataURL('image/jpeg', 0.92)
      : fid === post.format || !post.design ? post.image : await renderToDataURL({ ...post.design, format: fid })
    return (media[fid] = await uploadMedia(post, 'image', src, '-' + fid))
  }
  // Foto con música: Instagram solo admite música en Reels, así que ahí la imagen sale convertida en video
  const reelUrl = async (fid) => {
    const key = 'reel-' + fid
    if (media[key]) return media[key]
    const src = post.design ? await renderToDataURL({ ...post.design, format: fid }, 'image/jpeg', 0.95, 1080) : post.image
    return (media[key] = await uploadMedia(post, 'video', await makePhotoReel(src), '-' + key, videoPaths))
  }
  for (const p of post.platforms) {
    const acc = accounts[p]
    if (!acc) { results[p] = { ok: false, error: t('Cuenta no conectada') }; continue }
    if (!acc.real) {
      await new Promise((r) => setTimeout(r, 700))
      results[p] = { ok: true, demo: true }
      continue
    }
    const targets = postTargets(post, p)
    const done = [...(post.results?.[p]?.done || [])] // formatos ya publicados en un intento anterior: no se repiten
    const errors = []
    let main = null, unconfirmed = false
    const keep = (fid, r) => {
      done.push(fid)
      if (!main || fid !== 'ig-story') main = { permalink: r?.permalink, mediaId: r?.id } // el enlace/ID que se guarda es el del post, no el de la story
    }
    for (const fid of targets) {
      if (done.includes(fid)) continue
      try {
        // Si el intento anterior quedó sin confirmar, primero se mira si en realidad salió
        if (unsure(post.results?.[p])) {
          const sent = await confirmSent(post, p, fid)
          if (sent) { keep(fid, sent); continue }
        }
        const m = {}
        const music = p === 'instagram' && fid !== 'ig-story' ? activeMusic(post) : null
        const reel = !isVideo && !!music && !!post.image
        if (music) m.audio = { id: music.id, volume: music.volume, videoVolume: music.videoVolume }
        // Con música de Instagram el archivo debe ser MP4 con pista de audio: si el video no la tiene, se le agrega una en silencio
        if (isVideo && music) m.videoUrl = media['video-music'] ||= await uploadMedia(post, 'video', await ensureAudioTrack(await loadVideo(post.id)), '-music', videoPaths)
        else if (isVideo) m.videoUrl = media.video ||= await uploadMedia(post, 'video', undefined, '', videoPaths)
        else if (reel) m.videoUrl = await reelUrl(fid)
        else if (post.image) m.imageUrl = await imageUrl(fid)
        let r
        try {
          r = await withTimeout(socialCall('publish', {
            platform: p, postId: post.id, caption: fid === 'ig-story' ? '' : post.caption, subject: post.subject, recipients: post.recipients,
            mediaType: reel ? 'video' : post.mediaType || 'photo', format: fid, ...m,
          }), PUBLISH_MS, 'timeout', true)
        } catch (e) {
          if (!e.network) throw e
          r = { pending: true }
        }
        if (r?.pending) {
          onWaiting?.()
          keep(fid, await waitForResult(post, p, fid))
        } else keep(fid, r?.result)
      } catch (e) {
        if (e.unconfirmed || e.network) unconfirmed = true
        errors.push(targets.length > 1 ? `${getFormat(fid).short}: ${e.message}` : e.message)
      }
    }
    results[p] = errors.length ? { ok: false, error: errors.join(' · '), done, unconfirmed, ...main } : { ok: true, done, ...main }
  }
  // Facebook descarga el video de forma asíncrona: si va en la publicación, se deja para la limpieza posterior
  if (videoPaths.length && !post.platforms.includes('facebook')) await supabase.storage.from('post-media').remove(videoPaths).catch(() => {})
  return results
}

const VIDEO_EXT = /\.(mp4|mov|webm|m4v)$/i
/** Borra de Storage los videos temporales de publicación con más de 1 h (ya los descargaron las redes). */
export async function cleanupPostMedia() {
  try {
    const uid = await workspaceId()
    if (!uid) return
    const { data } = await supabase.storage.from('post-media').list(uid, { limit: 1000 })
    const old = (data || []).filter((f) => VIDEO_EXT.test(f.name) && Date.now() - new Date(f.created_at || 0).getTime() > 3600000)
    if (old.length) await supabase.storage.from('post-media').remove(old.map((f) => `${uid}/${f.name}`))
    // Archivos preparados para publicar desde el servidor que quedaron sin usar (más de 45 días)
    const { data: sched } = await supabase.storage.from('post-media').list(`${uid}/sched`, { limit: 1000 })
    const stale = (sched || []).filter((f) => f.name && Date.now() - new Date(f.created_at || Date.now()).getTime() > 45 * 86400000)
    if (stale.length) await supabase.storage.from('post-media').remove(stale.map((f) => `${uid}/sched/${f.name}`))
  } catch { /* ignore */ }
}

// ---- Asistente de texto (plantillas locales, sin IA externa) ----
const TONES = {
  es: {
    inspirador: {
      open: ['✨ Hoy es un buen día para empezar.', '🔥 Lo que haces hoy construye tu mañana.', '🌟 Cree en el proceso.'],
      close: ['¿Qué paso darás hoy? Cuéntanos 👇', 'Guárdalo para recordarlo 📌', 'Comparte esto con alguien que lo necesite 💛'],
    },
    profesional: {
      open: ['📊 Información clave sobre {t}.', '💼 Lo que necesitas saber de {t}.', '✅ {t}: puntos esenciales.'],
      close: ['Más información en nuestro perfil.', 'Escríbenos por mensaje directo.', 'Síguenos para más contenido de valor.'],
    },
    divertido: {
      open: ['😎 Plot twist: {t} acaba de llegar.', '🎉 Atención, atención… ¡hablemos de {t}!', '🤩 Si te gusta {t}, esto es para ti.'],
      close: ['Etiqueta a tu mejor amigo 👯', 'Comenta con un emoji si estás de acuerdo 🙌', '¿Team sí o team no? 👇'],
    },
    promocional: {
      open: ['🚨 ¡Novedad! {t} ya disponible.', '🎁 Oferta especial: {t}.', '⏰ Por tiempo limitado: {t}.'],
      close: ['Haz clic en el link de la bio 🔗', 'Escríbenos para reservar tu lugar 📩', 'No te lo pierdas, ¡corre! 🏃'],
    },
  },
  en: {
    inspirador: {
      open: ['✨ Today is a great day to start.', '🔥 What you do today builds your tomorrow.', '🌟 Trust the process.'],
      close: ['What step will you take today? Tell us 👇', 'Save it as a reminder 📌', 'Share this with someone who needs it 💛'],
    },
    profesional: {
      open: ['📊 Key insights about {t}.', '💼 What you need to know about {t}.', '✅ {t}: the essentials.'],
      close: ['More information on our profile.', 'Send us a direct message.', 'Follow us for more valuable content.'],
    },
    divertido: {
      open: ['😎 Plot twist: {t} just arrived.', '🎉 Attention, attention… let’s talk about {t}!', '🤩 If you like {t}, this one is for you.'],
      close: ['Tag your best friend 👯', 'Comment with an emoji if you agree 🙌', 'Team yes or team no? 👇'],
    },
    promocional: {
      open: ['🚨 New! {t} is now available.', '🎁 Special offer: {t}.', '⏰ Limited time: {t}.'],
      close: ['Tap the link in our bio 🔗', 'Message us to book your spot 📩', 'Don’t miss out, hurry! 🏃'],
    },
  },
}
export const TONE_LIST = ['inspirador', 'profesional', 'divertido', 'promocional']
const pick = (a) => a[Math.floor(Math.random() * a.length)]

export function generateCaption(topic, tone) {
  const T = (TONES[getLang()] || TONES.es)[tone]
  const tp = topic.trim() || t('nuestro contenido')
  return `${pick(T.open).replaceAll('{t}', tp)}\n\n${t('{topic} es parte de lo que nos mueve en GLOBAL ZION.', { topic: tp.charAt(0).toUpperCase() + tp.slice(1) })}\n\n${pick(T.close)}`
}

/** Reduce una imagen (dataURL) para enviarla a Gemini sin gastar ancho de banda. */
export function shrinkImage(dataUrl, max = 768) {
  return new Promise((res) => {
    const im = new Image()
    im.onload = () => {
      const s = Math.min(1, max / Math.max(im.width, im.height))
      const c = document.createElement('canvas')
      c.width = Math.round(im.width * s); c.height = Math.round(im.height * s)
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height)
      res(c.toDataURL('image/jpeg', 0.8))
    }
    im.onerror = () => res(null)
    im.src = dataUrl
  })
}

/** Llama a una Edge Function con un tiempo máximo: si el servidor se cuelga, falla en vez de quedar cargando para siempre. */
export function invokeFn(name, body, ms = 45000) {
  let timer
  const limit = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(t('La IA tardó demasiado en responder. Intenta de nuevo.'))), ms) })
  return Promise.race([supabase.functions.invoke(name, { body }), limit]).finally(() => clearTimeout(timer))
}

/** Genera el texto con Gemini a través de la Edge Function `generate-caption` (la API key nunca está en el navegador). */
export async function generateCaptionAI({ topic, tone, networks, maxLen, maxTags, mediaType, image, frames }) {
  const { data, error } = await invokeFn('generate-caption', { topic, tone, networks, maxLen, maxTags, mediaType, image, frames, lang: getLang() }, 45000)
  if (error) {
    let msg = error.message
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error } catch { /* ignore */ }
    logAI('gemini', 'Textos', isLimitMsg(msg) ? 'limit' : 'error')
    throw new Error(msg)
  }
  if (!data?.caption) throw new Error(data?.error || t('La IA no devolvió texto'))
  logAI('gemini', 'Textos')
  return data.caption
}

/** Mira la imagen o los fotogramas del video y devuelve { title, description, tags } con Gemini. */
export async function generatePostSheetAI({ topic, tone, networks, maxLen, maxTags, mediaType, image, frames }) {
  const { data, error } = await invokeFn('generate-caption', { structured: true, topic, tone, networks, maxLen, maxTags, mediaType, image, frames, lang: getLang() }, 150000)
  if (error) {
    let msg = error.message
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error } catch { /* ignore */ }
    logAI('gemini', 'Textos', isLimitMsg(msg) ? 'limit' : 'error')
    throw new Error(msg)
  }
  if (!data?.title && !data?.description) throw new Error(data?.error || t('La IA no devolvió texto'))
  logAI('gemini', 'Textos')
  return { title: data.title || '', description: data.description || '', tags: data.tags || [] }
}

/** Escribe los textos del diseño (uno por capa activa, en orden) con Gemini vía `generate-texts`. */
export async function generateLayerTextsAI({ layers, topic }) {
  const { data, error } = await invokeFn('generate-texts', { layers: layers.map((l) => ({ text: l.text, size: l.size, y: l.y })), topic, lang: getLang() }, 25000)
  if (error) {
    let msg = error.message
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error } catch { /* ignore */ }
    logAI('gemini', 'Textos', isLimitMsg(msg) ? 'limit' : 'error')
    throw new Error(msg)
  }
  if (!Array.isArray(data?.texts) || !data.texts.length) throw new Error(data?.error || t('La IA no devolvió texto'))
  logAI('gemini', 'Textos')
  return data.texts
}

/**
 * Chat de la publicación (función `refine-post`): corrige textos y propone cambios de diseño.
 * `image` es una imagen de referencia opcional (dataURL ya reducido).
 */
export async function refinePostAI(body) {
  const { data, error } = await invokeFn('refine-post', { ...body, lang: getLang() }, 150000)
  if (error) {
    let msg = error.message
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error } catch { /* ignore */ }
    logAI('gemini', 'Textos', isLimitMsg(msg) ? 'limit' : 'error')
    throw new Error(msg)
  }
  if (!data?.points?.length) throw new Error(data?.error || t('La IA no devolvió texto'))
  logAI('gemini', 'Textos')
  return data
}

/** Genera o edita una imagen con Gemini vía la Edge Function `generate-image`. Devuelve un dataURL. */
export async function generateImageAI({ prompt, aspectRatio, image }) {
  const { data, error } = await invokeFn('generate-image', { prompt, aspectRatio, image }, 100000)
  if (error) {
    let msg = error.message
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error } catch { /* ignore */ }
    throw new Error(msg)
  }
  if (!data?.image) throw new Error(data?.error || t('La IA no devolvió una imagen'))
  logAI(/^(cloudflare|pollinations)$/.test(data.model) ? data.model : 'gemini', 'Imágenes')
  // El generador gratuito (Pollinations) estampa su marca en la esquina inferior derecha: se recorta la franja de abajo
  return data.model === 'pollinations' ? cropWatermark(data.image) : data.image
}

/** Quita la franja inferior (donde va la marca de agua) y reescala al tamaño original, centrando el encuadre. */
function cropWatermark(dataUrl, cut = 0.09) {
  return new Promise((res) => {
    const im = new Image()
    im.onload = () => {
      const W = im.naturalWidth, H = im.naturalHeight
      const sw = W * (1 - cut), sh = H * (1 - cut)
      const c = document.createElement('canvas')
      c.width = W; c.height = H
      c.getContext('2d').drawImage(im, (W - sw) / 2, 0, sw, sh, 0, 0, W, H)
      res(c.toDataURL('image/jpeg', 0.92))
    }
    im.onerror = () => res(dataUrl)
    im.src = dataUrl
  })
}

export function suggestHashtags(topic) {
  const words = topic.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 3)
  const base = ['globalzion', 'contenido', 'marketingdigital', 'redessociales', 'emprendimiento', 'viral', 'fyp', 'reels']
  return [...new Set([...words, ...base])].slice(0, 12).map((w) => '#' + w)
}

// ---- Google Identity Services (inicio de sesión con Google) ----
export const GOOGLE_CLIENT_ID = env.VITE_GOOGLE_CLIENT_ID || ''

export function decodeJwt(token) {
  const b = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
  return JSON.parse(decodeURIComponent(escape(atob(b))))
}

let gsiPromise
export function loadGoogle() {
  if (window.google?.accounts?.id) return Promise.resolve(window.google)
  gsiPromise ||= new Promise((res, rej) => {
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.onload = () => res(window.google)
    s.onerror = () => rej(new Error('No se pudo cargar Google'))
    document.head.appendChild(s)
  })
  return gsiPromise
}
