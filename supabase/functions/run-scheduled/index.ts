// Supabase Edge Function: publica en Instagram, Facebook y TikTok lo programado cuya hora ya llegó,
// aunque la app esté cerrada. La llama cada minuto la tarea de la migración 20261201000000_scheduled_publish.sql.
//
// Es un solo archivo (sin imports locales) para poder pegarlo tal cual en el editor del panel de Supabase.
// Despliegue (sin verificación JWT, porque la tarea programada no manda token de usuario):
//   supabase functions deploy run-scheduled --no-verify-jwt --project-ref bknwnurzxaxtkgnrriva
//
// Qué publica: lo que la app dejó preparado al programar (`post.prepared`: imágenes por formato y Reels de foto con música)
// y los videos guardados en la nube (bucket post-videos). Lo que no pueda hacerse aquí (p. ej. correo, o publicaciones
// programadas antes de esta función) se deja programado: la app lo envía cuando se abra, como siempre.
import { createClient } from 'npm:@supabase/supabase-js@2'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
class HttpError extends Error {
  status: number
  constructor(status: number, m: string) { super(m); this.status = status }
}
const env = (k: string) => Deno.env.get(k) || ''
const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'))
const GRAPH = 'https://graph.facebook.com/v21.0'
const GRAPH_AUDIO = 'https://graph.facebook.com/v22.0'
const TT = 'https://open.tiktokapis.com/v2'
const TIKTOK = { id: env('TIKTOK_CLIENT_KEY'), secret: env('TIKTOK_CLIENT_SECRET') }
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' }
const qs = (o: Record<string, string>) => new URLSearchParams(o).toString()
const MAX_PER_RUN = 3 // lo demás sale en la siguiente vuelta (cada minuto)
const SERVER_NETS = ['instagram', 'facebook', 'tiktok']

const getJson = async (url: string, init?: RequestInit) => {
  const r = await fetch(url, init)
  const d = await r.json().catch(() => ({}))
  if (!r.ok || d.error) throw new HttpError(502, d.error?.message || d.error_description || (typeof d.error === 'string' ? d.error : '') || `Error ${r.status}`)
  return d
}
const ttJson = async (url: string, init?: RequestInit) => {
  const r = await fetch(url, init)
  const d = await r.json().catch(() => ({}))
  const code = d.error?.code
  if (!r.ok || (code && code !== 'ok') || d.error_description) throw new HttpError(502, d.error?.message || d.error_description || `TikTok: error ${r.status}`)
  return d
}

type Acc = { account_id: string; access_token: string; refresh_token: string | null; expires_at: string | null }
type Job = { caption?: string; imageUrl?: string; videoUrl?: string; mediaType?: string; format?: string; audio?: { id?: string; volume?: number; videoVolume?: number } }
const level = (v: unknown) => Math.min(100, Math.max(1, Math.round(Number(v)) || 100))

// ---- Formatos (igual que src/lib/formats.js) ----
const designFormats = (d: { formats?: string[]; format?: string } | undefined) => (d?.formats?.length ? d.formats : [d?.format || 'ig-square'])
function formatsFor(platform: string, formats: string[]) {
  const feed = formats.find((f) => f !== 'ig-story')
  if (platform === 'instagram') return [...(feed ? [feed] : []), ...(formats.includes('ig-story') ? ['ig-story'] : [])]
  return [feed || formats[0]]
}
// deno-lint-ignore no-explicit-any
function postTargets(post: any, platform: string): string[] {
  const base = post.mediaType === 'video' || !post.design ? [post.format] : formatsFor(platform, designFormats(post.design))
  if (platform !== 'instagram') return base
  if (post.story === true) return base.includes('ig-story') ? base : [...base, 'ig-story']
  const feed = base.filter((f: string) => f !== 'ig-story')
  return post.story === false && feed.length ? feed : base
}

// ---- Publicación (copia de la función `social`) ----
async function publishInstagram(a: Acc, j: Job) {
  const ig = a.account_id, tk = a.access_token
  const isVideo = j.mediaType === 'video' && j.videoUrl
  if (!isVideo && !j.imageUrl) throw new HttpError(400, 'Instagram necesita una imagen o un video')
  const body: Record<string, string> = { access_token: tk }
  if (isVideo) {
    body.video_url = j.videoUrl!
    body.media_type = j.format === 'ig-story' ? 'STORIES' : 'REELS'
    if (j.caption) body.caption = j.caption
  } else {
    body.image_url = j.imageUrl!
    if (j.format === 'ig-story') body.media_type = 'STORIES'
    else if (j.caption) body.caption = j.caption
  }
  const music = body.media_type === 'REELS' && j.audio?.id ? j.audio : null
  if (music) body.audio_configuration = JSON.stringify({ audio_id: String(music.id), audio_volume: level(music.volume), video_volume: level(music.videoVolume) })
  const c = await getJson(`${music ? GRAPH_AUDIO : GRAPH}/${ig}/media`, { method: 'POST', headers: FORM, body: qs(body) })
  for (let i = 0; i < 40; i++) {
    const s = await getJson(`${GRAPH}/${c.id}?` + qs({ fields: 'status_code,status', access_token: tk }))
    if (s.status_code === 'FINISHED') break
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') {
      console.error('Instagram rechazó el medio', JSON.stringify({ status: s.status, code: s.status_code, music: !!music, format: j.format }))
      const why = s.status && s.status !== s.status_code ? ` (${String(s.status).slice(0, 300)})` : ''
      const hint = music ? '. Llevaba música de Instagram: prueba con otra pista o publícalo sin música' : ''
      throw new HttpError(502, `Instagram no pudo procesar el archivo${why}${hint}`)
    }
    await new Promise((r) => setTimeout(r, 3000))
  }
  let p: { id?: string }
  try {
    p = await getJson(`${GRAPH}/${ig}/media_publish`, { method: 'POST', headers: FORM, body: qs({ creation_id: c.id, access_token: tk }) })
  } catch (e) {
    await new Promise((r) => setTimeout(r, 5000))
    const s = await getJson(`${GRAPH}/${c.id}?` + qs({ fields: 'status_code', access_token: tk })).catch(() => null)
    if (s?.status_code !== 'PUBLISHED') throw e
    p = {}
  }
  if (!p.id) return { id: undefined, permalink: undefined }
  let permalink: string | undefined
  try { permalink = (await getJson(`${GRAPH}/${p.id}?` + qs({ fields: 'permalink', access_token: tk }))).permalink } catch { /* opcional */ }
  return { id: p.id, permalink }
}

async function publishFacebook(a: Acc, j: Job) {
  const page = a.account_id, tk = a.access_token
  const post = (path: string, o: Record<string, string>) => getJson(`${GRAPH}/${page}/${path}`, { method: 'POST', headers: FORM, body: qs({ ...o, access_token: tk }) })
  if (j.mediaType === 'video' && j.videoUrl) return post('videos', { file_url: j.videoUrl, description: j.caption || '' })
  if (j.imageUrl) return post('photos', { url: j.imageUrl, caption: j.caption || '', published: 'true' })
  if (!j.caption) throw new HttpError(400, 'La publicación está vacía')
  return post('feed', { message: j.caption })
}

async function tiktokToken(ws: string, a: Acc) {
  if (a.expires_at && new Date(a.expires_at).getTime() > Date.now()) return a.access_token
  if (!a.refresh_token) throw new HttpError(401, 'Reconecta tu cuenta de TikTok')
  const t = await ttJson(`${TT}/oauth/token/`, { method: 'POST', headers: FORM, body: qs({ client_key: TIKTOK.id, client_secret: TIKTOK.secret, grant_type: 'refresh_token', refresh_token: a.refresh_token }) })
  await admin.from('social_accounts').update({ access_token: t.access_token, refresh_token: t.refresh_token || a.refresh_token, expires_at: new Date(Date.now() + (t.expires_in - 60) * 1000).toISOString() }).eq('user_id', ws).eq('platform', 'tiktok')
  return t.access_token as string
}

async function publishTikTok(ws: string, a: Acc, j: Job) {
  if (!(j.mediaType === 'video' && j.videoUrl)) throw new HttpError(400, 'TikTok solo permite publicar videos desde aquí. Sube un video para publicar en TikTok.')
  const tk = await tiktokToken(ws, a)
  const H = { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json; charset=UTF-8' }
  const info = await ttJson(`${TT}/post/publish/creator_info/query/`, { method: 'POST', headers: H, body: '{}' })
  const opts: string[] = info.data?.privacy_level_options || ['SELF_ONLY']
  const privacy = opts.includes('PUBLIC_TO_EVERYONE') ? 'PUBLIC_TO_EVERYONE' : opts.includes('SELF_ONLY') ? 'SELF_ONLY' : opts[0]
  const vr = await fetch(j.videoUrl)
  if (!vr.ok) throw new HttpError(502, 'No se pudo leer el video guardado')
  const bytes = new Uint8Array(await vr.arrayBuffer())
  const size = bytes.length
  const MB = 1024 * 1024
  const chunk = size <= 64 * MB ? size : 32 * MB
  const total = Math.max(1, Math.floor(size / chunk))
  const init = await ttJson(`${TT}/post/publish/video/init/`, {
    method: 'POST', headers: H,
    body: JSON.stringify({
      post_info: { title: (j.caption || '').slice(0, 2200), privacy_level: privacy, disable_duet: false, disable_comment: false, disable_stitch: false },
      source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: total },
    }),
  })
  const { upload_url, publish_id } = init.data || {}
  if (!upload_url) throw new HttpError(502, 'TikTok no entregó la URL de subida')
  for (let i = 0; i < total; i++) {
    const start = i * chunk
    const end = i === total - 1 ? size : start + chunk
    const r = await fetch(upload_url, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(end - start), 'Content-Range': `bytes ${start}-${end - 1}/${size}` }, body: bytes.slice(start, end) })
    if (!r.ok && r.status !== 206) throw new HttpError(502, `TikTok rechazó la subida (${r.status})`)
  }
  let status = ''
  for (let i = 0; i < 10; i++) {
    const s = await ttJson(`${TT}/post/publish/status/fetch/`, { method: 'POST', headers: H, body: JSON.stringify({ publish_id }) })
    status = s.data?.status || ''
    if (status === 'PUBLISH_COMPLETE') break
    if (status === 'FAILED') throw new HttpError(502, 'TikTok no pudo publicar: ' + (s.data?.fail_reason || 'error desconocido'))
    await new Promise((r) => setTimeout(r, 3000))
  }
  return { id: publish_id, private: privacy === 'SELF_ONLY', status }
}

// ---- Registro de cada envío (el mismo de la función `social`: la app lo consulta para confirmar) ----
type JobKey = { workspace: string; post_id: string; platform: string; format: string }
const writeJob = (k: JobKey, state: string, result: unknown = null, error: string | null = null) =>
  admin.from('publish_jobs').upsert({ ...k, state, result, error, updated_at: new Date().toISOString() })

// ---- Una publicación ----
// deno-lint-ignore no-explicit-any
type Post = any

/** ¿Puede publicarse desde aquí? Devuelve el motivo si no. */
function serverBlocker(post: Post): string | null {
  const nets: string[] = post.platforms || []
  if (!nets.length) return 'sin redes'
  if (nets.some((p) => !SERVER_NETS.includes(p))) return 'incluye una red que solo publica la app'
  if (post.mediaType === 'video') return null
  const music = post.igMusic && !post.igMusic.off ? post.igMusic : null
  for (const p of nets) for (const fid of postTargets(post, p)) {
    const reel = p === 'instagram' && fid !== 'ig-story' && !!music && !!post.image
    const ready = post.prepared?.[reel ? 'reel-' + fid : fid]
    const canMain = !reel && fid === post.format && String(post.image || '').startsWith('data:')
    if (!ready && !canMain) return 'falta preparar ' + fid
  }
  return null
}

async function dataUrlToStorage(ws: string, id: string, dataUrl: string) {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl)
  if (!m) throw new HttpError(400, 'Imagen no válida')
  const bin = atob(m[2])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const path = `${ws}/sched/${id}-main-${Date.now()}.${m[1] === 'image/png' ? 'png' : 'jpg'}`
  const { error } = await admin.storage.from('post-media').upload(path, bytes, { contentType: m[1], upsert: true })
  if (error) throw new HttpError(500, error.message)
  return { url: admin.storage.from('post-media').getPublicUrl(path).data.publicUrl, path }
}

async function runPost(ws: string, post: Post) {
  const results: Record<string, { ok: boolean; error?: string; done?: string[]; permalink?: string; mediaId?: string }> = {}
  const temp: string[] = [...(post.prepared?.paths || [])]
  const isVideo = post.mediaType === 'video'
  let videoUrl = ''
  if (isVideo) {
    const { data, error } = await admin.storage.from('post-videos').createSignedUrl(`${ws}/${post.id}`, 7200)
    if (error || !data) throw new HttpError(404, 'No se encontró el video guardado en la nube')
    videoUrl = data.signedUrl
  }
  const main: Record<string, string> = {}
  for (const p of post.platforms as string[]) {
    const { data: acc } = await admin.from('social_accounts').select('*').eq('user_id', ws).eq('platform', p).maybeSingle()
    if (!acc) { results[p] = { ok: false, error: 'Cuenta no conectada' }; continue }
    const targets = postTargets(post, p)
    const done: string[] = [...(post.results?.[p]?.done || [])]
    const errors: string[] = []
    let keep: { permalink?: string; mediaId?: string } | null = null
    for (const fid of targets) {
      if (done.includes(fid)) continue
      const key: JobKey = { workspace: ws, post_id: post.id, platform: p, format: fid }
      try {
        const music = p === 'instagram' && fid !== 'ig-story' && post.igMusic && !post.igMusic.off ? post.igMusic : null
        const reel = !isVideo && !!music && !!post.image
        const j: Job = { caption: fid === 'ig-story' ? '' : post.caption, mediaType: reel ? 'video' : post.mediaType || 'photo', format: fid }
        if (music) j.audio = { id: music.id, volume: music.volume, videoVolume: music.videoVolume }
        if (isVideo) j.videoUrl = videoUrl
        else if (reel) j.videoUrl = post.prepared?.['reel-' + fid]
        else j.imageUrl = post.prepared?.[fid] || (main[fid] ||= await (async () => { const u = await dataUrlToStorage(ws, post.id, post.image); temp.push(u.path); return u.url })())
        await writeJob(key, 'running')
        const r = p === 'instagram' ? await publishInstagram(acc, j) : p === 'facebook' ? await publishFacebook(acc, j) : await publishTikTok(ws, acc, j)
        await writeJob(key, 'done', r)
        done.push(fid)
        if (!keep || fid !== 'ig-story') keep = { permalink: (r as { permalink?: string }).permalink, mediaId: (r as { id?: string }).id }
      } catch (e) {
        const m = (e as Error).message || 'Error'
        await writeJob(key, 'error', null, m)
        errors.push(targets.length > 1 ? `${fid}: ${m}` : m)
      }
    }
    results[p] = errors.length ? { ok: false, error: errors.join(' · '), done, ...(keep || {}) } : { ok: true, done, ...(keep || {}) }
  }
  return { results, temp, isVideo }
}

async function alert(ws: string, event: string, post: Post, results: Record<string, { ok: boolean; error?: string }>) {
  const failed = Object.entries(results).filter(([, r]) => !r.ok)
  try {
    await fetch(`${env('SUPABASE_URL')}/functions/v1/push`, {
      method: 'POST', headers: { Authorization: `Bearer ${env('SUPABASE_SERVICE_ROLE_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'send', workspace: ws, event, postId: post.id, caption: String(post.sheet?.title || post.caption || '').slice(0, 120), platforms: post.platforms || [], errors: failed.map(([k, r]) => `${k}: ${r.error}`).join(' · ').slice(0, 300) }),
    })
  } catch { /* el aviso nunca detiene la publicación */ }
}

async function publishDue(ws: string, id: string) {
  const { data: claimed, error } = await admin.rpc('claim_due_post', { p_ws: ws, p_id: id })
  if (error || !claimed) return false // la tomó otra sesión o ya no corresponde
  const post: Post = claimed
  let out
  try {
    out = await runPost(ws, post)
  } catch (e) {
    const m = (e as Error).message || 'Error'
    out = { results: Object.fromEntries((post.platforms || []).map((p: string) => [p, { ok: false, error: m }])), temp: [] as string[], isVideo: false }
  }
  const allOk = Object.values(out.results).every((r) => r.ok)
  const next = { ...post, status: allOk ? 'published' : 'failed', results: out.results, ...(allOk ? { publishedAt: Date.now(), publishedBy: post.publishedBy || post.author || null } : {}) }
  if (allOk) delete next.prepared
  await admin.from('posts').update({ data: next, updated_at: new Date().toISOString() }).eq('user_id', ws).eq('id', id)
  if (allOk) {
    // Ya publicado: el video y los archivos temporales sobran (la captura queda en post.image)
    if (post.mediaType === 'video') await admin.storage.from('post-videos').remove([`${ws}/${id}`]).catch(() => {})
    if (out.temp.length) await admin.storage.from('post-media').remove(out.temp).catch(() => {})
    if (post.contentId) await admin.from('content_items').update({ published_at: new Date().toISOString() }).eq('id', post.contentId).is('published_at', null)
  }
  await alert(ws, allOk ? 'published' : 'failed', post, out.results)
  return true
}

Deno.serve(async () => {
  try {
    // Solo se leen los datos livianos de cada programada; el resto (imágenes) se descarga solo de las vencidas
    const { data: rows, error } = await admin.from('posts').select('user_id,id,due:data->>scheduledAt').filter('data->>status', 'eq', 'scheduled')
    if (error) throw new HttpError(500, error.message)
    const now = Date.now()
    const due = (rows || []).filter((r: { due: string | null }) => Number(r.due) > 0 && Number(r.due) <= now).slice(0, 12)
    const ready: { ws: string; id: string }[] = []
    for (const r of due as { user_id: string; id: string }[]) {
      const { data: full } = await admin.from('posts').select('data').eq('user_id', r.user_id).eq('id', r.id).maybeSingle()
      const why = full ? serverBlocker(full.data) : 'no existe'
      if (why) { console.log('Se deja para la app:', r.id, why); continue }
      ready.push({ ws: r.user_id, id: r.id })
      if (ready.length >= MAX_PER_RUN) break
    }
    const outcome = await Promise.all(ready.map(({ ws, id }) => publishDue(ws, id).catch((e) => { console.error('Falló', id, (e as Error).message); return false })))
    return json({ due: due.length, published: outcome.filter(Boolean).length })
  } catch (e) {
    return json({ error: (e as Error).message || 'Error' }, e instanceof HttpError ? e.status : 500)
  }
})
