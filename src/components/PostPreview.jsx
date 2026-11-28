import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useApp } from '../lib/store.jsx'
import { loadVideo } from '../lib/mediaStore.js'
import { PLATFORMS, EMAIL_PROVIDERS } from '../lib/formats.js'
import { t, useLang } from '../lib/i18n.jsx'
import { socialCall } from '../lib/social.js'
import IgMusic from './IgMusic.jsx'
import AudioMix from './AudioMix.jsx'
import { audioMode } from '../lib/audioMix.js'
import AutoPost from './AutoPost.jsx'
import { canQuickEdit } from '../lib/designInfo.js'
import { renderToDataURL } from '../lib/render.js'
import { composeCaption, sheetFromCaption } from '../lib/postSheet.js'
import { editorBridge } from '../lib/aliciaHelp.js'
import { Avatar, PlatformLogo, StatusTag, Icon, fmtDate } from './ui.jsx'

function Media({ p, vurl, className }) {
  if (p.mediaType === 'video' && vurl) return <video className={className} src={vurl} poster={p.image} controls playsInline />
  // Video ya publicado: solo se conserva una captura como referencia
  return p.image ? <img className={className} src={p.image} alt={p.mediaType === 'video' ? t('Captura del video publicado') : ''} title={p.mediaType === 'video' ? t('Captura del video publicado') : undefined} /> : null
}

const Av = ({ name }) => <span className="sim-av">{(name || '?').replace('@', '').slice(0, 1).toUpperCase()}</span>

/**
 * La canción de Instagram no viene dentro del video (Instagram la agrega al publicar): aquí suena su muestra aparte.
 * Se puede escuchar sola y también acompaña al video cuando se reproduce.
 */
function Song({ music, video, onSwap }) {
  const audio = useRef(null)
  const [url, setUrl] = useState(null)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState(false)
  // El enlace de la muestra caduca, así que se pide cada vez que se abre. Se pide antes del toque: el iPhone lo exige
  const load = () => socialCall('audio-info', { audioId: music.id }).then((r) => r.track?.preview || null).catch(() => null)
  useEffect(() => {
    let alive = true
    load().then((u) => { if (alive) setUrl(u) })
    return () => { alive = false }
  }, [music.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Al cerrar la vista previa o cambiar de red, la canción se detiene
  useEffect(() => { const a = audio.current; return () => a.pause() }, [])

  const level = (v, fallback) => Math.min(1, Math.max(0, (v ?? fallback) / 100))
  const start = () => {
    audio.current.volume = level(music.volume, 100)
    return audio.current.play()
  }
  const toggle = async () => {
    const a = audio.current
    if (!a.paused) return a.pause()
    setError(false)
    try {
      if (!url) {
        const u = await load()
        if (!u) throw new Error()
        a.src = u
        setUrl(u)
      }
      await start()
    } catch { setError(true) }
  }
  // La mezcla se oye al instante, mientras se ajusta. El iPhone no deja cambiar el volumen, pero sí silenciar
  const off = !!music.off
  const solo = audioMode(music) === 'music'
  useEffect(() => {
    if (audio.current) audio.current.volume = level(music.volume, 100)
    if (video) { video.volume = off ? 1 : level(music.videoVolume, 100); video.muted = solo }
  }, [video, url, music.volume, music.videoVolume, off, solo]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (off && video) audio.current?.pause() }, [off, video])

  useEffect(() => {
    const v = video
    if (!v || !url || off) return undefined
    const play = () => {
      v.volume = level(music.videoVolume, 100)
      if (v.currentTime < audio.current.duration) audio.current.currentTime = v.currentTime
      start().catch(() => {}) // si el teléfono no lo permite, queda el botón de la canción
    }
    const pause = () => audio.current?.pause()
    const resume = () => { if (!v.paused) play() } // al adelantar o tras una carga, solo si el video está andando
    const events = [['play', play], ['playing', resume], ['seeked', resume], ['pause', pause], ['waiting', pause]]
    events.forEach(([name, fn]) => v.addEventListener(name, fn))
    return () => events.forEach(([name, fn]) => v.removeEventListener(name, fn))
  }, [video, url, off, music.volume, music.videoVolume]) // eslint-disable-line react-hooks/exhaustive-deps

  const name = [music.title, music.artist].filter(Boolean).join(' · ')
  return (
    <div className={'sim-song' + (playing ? ' on' : '') + (off ? ' off' : '')}>
      <button type="button" onClick={toggle} aria-label={(playing ? t('Pausar') : t('Escuchar')) + ' ' + music.title}>{playing ? '⏸' : '▶'}</button>
      <div>
        <b>♫ {name}</b>
        <small>{error ? t('No se puede escuchar esta pista desde la app.') : off ? t('Canción apagada: no se publica.') : t('Muestra de la canción: Instagram la agrega al publicar.')}</small>
      </div>
      {onSwap && <button type="button" className="sim-swap" onClick={() => { audio.current.pause(); video?.pause(); onSwap() }}>🔁 {t('Cambiar')}</button>}
      <audio ref={audio} src={url || undefined} preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
    </div>
  )
}

/** Cambio rápido de la canción, sin pasar por el editor. */
function SongPicker({ post, onChange, onClose, notify }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  return createPortal(
    <div className="modal-bg" onClick={(e) => { e.stopPropagation(); onClose() }} role="dialog" aria-modal="true" aria-label={t('Cambiar música')}>
      <div className="modal song-modal" onClick={(e) => e.stopPropagation()}>
        <IgMusic value={post.igMusic} onChange={onChange} onClose={onClose} notify={notify} photo={post.mediaType !== 'video'} />
      </div>
    </div>,
    document.body,
  )
}

function Instagram({ p, h, vurl, when, onSwap, onMix }) {
  const [video, setVideo] = useState(null)
  // El video llega después de la captura: la referencia cambia con él para volver a buscarlo
  const holder = useCallback((el) => { if (el) setVideo(el.querySelector('video')) }, [vurl])
  return (
    <div className="sim sim-ig">
      <div className="sim-head"><Av name={h} /><b>{h.replace('@', '')}</b><span className="sim-dots">•••</span></div>
      <div ref={holder}><Media p={p} vurl={vurl} className="sim-media sq" /></div>
      {p.igMusic && <Song key={p.igMusic.id} music={p.igMusic} video={video} onSwap={onSwap} />}
      {p.igMusic && p.mediaType === 'video' && onMix && <AudioMix music={p.igMusic} onChange={onMix} />}
      <div className="sim-acts"><span>♡</span><span>💬</span><span>➤</span><span className="r">🔖</span></div>
      <div className="sim-body"><b>{h.replace('@', '')}</b> {p.caption}</div>
      <small className="sim-time">{when}</small>
    </div>
  )
}

function TikTok({ p, h, vurl }) {
  return (
    <div className="sim sim-tt">
      <Media p={p} vurl={vurl} className="sim-bg" />
      <div className="sim-shade" />
      <div className="sim-side"><span>♥<small>0</small></span><span>💬<small>0</small></span><span>🔖</span><span>➦</span></div>
      <div className="sim-cap"><b>@{h.replace('@', '')}</b><p>{p.caption}</p><small>♫ {t('sonido original')}</small></div>
    </div>
  )
}

function Facebook({ p, h, vurl, when }) {
  return (
    <div className="sim sim-fb">
      <div className="sim-head"><Av name={h} /><div><b>{h.replace('@', '')}</b><small>{when} · 🌐</small></div><span className="sim-dots">•••</span></div>
      <div className="sim-body">{p.caption}</div>
      <Media p={p} vurl={vurl} className="sim-media" />
      <div className="sim-stats"><span>👍 0</span><span>0 {t('comentarios')}</span></div>
      <div className="sim-fbacts"><span>👍 {t('Me gusta')}</span><span>💬 {t('Comentar')}</span><span>↗ {t('Compartir')}</span></div>
    </div>
  )
}

function X({ p, h, vurl, when }) {
  return (
    <div className="sim sim-x">
      <Av name={h} />
      <div className="sim-xmain">
        <div><b>{h.replace('@', '')}</b> <span className="mut">@{h.replace('@', '')} · {when}</span></div>
        <div className="sim-body">{p.caption}</div>
        <Media p={p} vurl={vurl} className="sim-media rd" />
        <div className="sim-xacts"><span>💬 0</span><span>🔁 0</span><span>♡ 0</span><span>📊 0</span></div>
      </div>
    </div>
  )
}

function LinkedIn({ p, h, vurl, when }) {
  return (
    <div className="sim sim-li">
      <div className="sim-head"><Av name={h} /><div><b>{h.replace('@', '')}</b><small>{t('Página')} · {when} · 🌐</small></div><span className="sim-dots">•••</span></div>
      <div className="sim-body">{p.caption}</div>
      <Media p={p} vurl={vurl} className="sim-media" />
      <div className="sim-stats"><span>👍 0</span><span>0 {t('comentarios')}</span></div>
      <div className="sim-fbacts"><span>👍 {t('Me gusta')}</span><span>💬 {t('Comentar')}</span><span>🔁 {t('Compartir')}</span><span>✉ {t('Enviar')}</span></div>
    </div>
  )
}

function YouTube({ p, h, vurl, when }) {
  const [title, ...rest] = (p.caption || '').split('\n')
  return (
    <div className="sim sim-yt">
      <div className="sim-ytmedia"><Media p={p} vurl={vurl} className="sim-media" /></div>
      <div className="sim-ytinfo">
        <h4>{title || t('(sin título)')}</h4>
        <div className="sim-head"><Av name={h} /><div><b>{h.replace('@', '')}</b><small>0 {t('suscriptores')} · {when}</small></div><span className="sim-ytsub">{t('Suscribirse')}</span></div>
        {rest.join('\n').trim() && <div className="sim-body">{rest.join('\n').trim()}</div>}
        <div className="sim-ytacts"><span>👍 0</span><span>👎</span><span>↗ {t('Compartir')}</span></div>
      </div>
    </div>
  )
}

function WhatsApp({ p, h, vurl, when, biz }) {
  const time = new Date(p.publishedAt || p.scheduledAt || p.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return (
    <div className="sim sim-wa">
      <div className="sim-wahead"><span>‹</span><Av name={h} /><div><b>{h}</b><small>{biz ? t('Cuenta de empresa') : t('en línea')}</small></div></div>
      <div className="sim-chat">
        <div className="sim-bubble">
          <Media p={p} vurl={vurl} className="sim-media rd" />
          {p.caption && <div className="sim-body">{p.caption}</div>}
          <small className="sim-ts">{time} <span className="chk">✓✓</span></small>
        </div>
      </div>
    </div>
  )
}

function Email({ p, h, vurl, prov, when }) {
  return (
    <div className="sim sim-em">
      <div className="sim-emtop">{prov || t('Correo')}</div>
      <h4>{p.subject || t('(sin asunto)')}</h4>
      <div className="sim-head"><Av name={h} /><div><b>{h}</b><small>{t('para')}: {p.recipients || '—'}</small></div><small className="r">{when}</small></div>
      <Media p={p} vurl={vurl} className="sim-media" />
      <div className="sim-body">{p.caption}</div>
    </div>
  )
}

/** Solo la imagen, a pantalla completa. Al tocarla se amplía sobre ese punto para revisar los detalles. */
function ImageZoom({ src, onClose }) {
  const [zoomed, setZoomed] = useState(false)
  const [closing, setClosing] = useState(false)
  const scroll = useRef(null)
  const image = useRef(null)
  const close = () => { if (closing) return; setClosing(true); setTimeout(onClose, 180) }
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  // x, y: punto de la imagen (0 a 1) que queda al centro al ampliar
  const toggle = (x = 0.5, y = 0.5) => {
    setZoomed(!zoomed)
    if (!zoomed) requestAnimationFrame(() => {
      const box = scroll.current, img = image.current
      box.scrollLeft = img.offsetLeft + x * img.offsetWidth - box.clientWidth / 2
      box.scrollTop = img.offsetTop + y * img.offsetHeight - box.clientHeight / 2
    })
  }
  const tapImage = (e) => {
    e.stopPropagation()
    const r = e.currentTarget.getBoundingClientRect()
    toggle((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)
  }
  return createPortal(
    <div className={'pv-zoom' + (zoomed ? ' zoomed' : '') + (closing ? ' out' : '')} onClick={(e) => { e.stopPropagation(); close() }} role="dialog" aria-modal="true">
      <div className="pvz-glow" style={{ backgroundImage: `url("${src}")` }} aria-hidden="true" />
      <div className="pvz-scroll" ref={scroll}>
        <img ref={image} src={src} alt="" onClick={tapImage} />
      </div>
      <button type="button" className="pvz-btn pvz-close" onClick={close} title={t('Cerrar')} aria-label={t('Cerrar')}><Icon name="x" size={20} /></button>
      <button type="button" className="pvz-btn pvz-toggle" onClick={(e) => { e.stopPropagation(); toggle() }}>
        <Icon name={zoomed ? 'zoomOut' : 'zoomIn'} size={18} /> {zoomed ? t('Ajustar') : t('Acercar')}
      </button>
    </div>,
    document.body,
  )
}

export default function PostPreview({ p, onClose, actions }) {
  const { accounts, session, savePost, notify, posts, access, openPlans } = useApp()
  const [vurl, setVurl] = useState(null)
  const [tab, setTab] = useState(p.platforms[0])
  useLang()
  useEffect(() => {
    if (p.mediaType !== 'video' || p.status === 'published') return
    let u
    loadVideo(p.id).then((b) => { if (b) { u = URL.createObjectURL(b); setVurl(u) } })
    return () => { if (u) URL.revokeObjectURL(u) }
  }, [p.id, p.mediaType])

  const [zoom, setZoom] = useState(null) // imagen abierta a pantalla completa
  const openZoom = (e) => { if (e.target.matches('img.sim-media, img.sim-bg')) setZoom(e.target.src) }

  const [swapping, setSwapping] = useState(false)
  const canSwap = ['draft', 'scheduled', 'failed'].includes(p.status) // lo publicado ya no se puede cambiar
  // Si el editor dejó esta publicación a medias, se actualiza también para que no vuelva lo anterior
  const patchWip = (changes) => {
    const key = `gz_wip_${session.id}_${p.id}`
    try {
      const wip = JSON.parse(localStorage.getItem(key))
      if (wip) localStorage.setItem(key, JSON.stringify({ ...wip, ...changes }))
    } catch { /* ignore */ }
  }
  const changeSong = (igMusic) => {
    savePost({ ...p, igMusic })
    patchWip({ igMusic, photoReel: p.mediaType !== 'video' })
    if (igMusic.id === p.igMusic.id) return // solo se movió el volumen
    setSwapping(false)
    notify(t('🎵 Canción cambiada por «{m}».', { m: igMusic.title }))
  }

  const [quick, setQuick] = useState(null) // «Edición rápida» abierta: la versión de la que parte
  const postsRef = useRef(posts); postsRef.current = posts // la imagen tarda en armarse: se guarda sobre lo último
  const quickReady = useMemo(() => canSwap && canQuickEdit(p), [canSwap, p.design, p.mediaType]) // eslint-disable-line react-hooks/exhaustive-deps
  /** ¿El editor tiene abierta esta misma publicación? Entonces la versión nueva va al editor. */
  const inEditor = () => editorBridge.current?.snapshot()?.id === p.id
  const openQuick = () => {
    if (!access.limits.autoPost) return openPlans(t('La publicación automática con IA está disponible en el plan Premium.'))
    const from = inEditor() ? editorBridge.current.design() : p
    if (!canQuickEdit(from)) return notify(t('Esta imagen no admite edición rápida: ábrela con «Ver y editar».'), 'err')
    return setQuick({ design: from.design, caption: from.caption, platforms: from.platforms })
  }
  const saveQuick = async (r) => {
    const from = quick
    setQuick(null)
    try {
      const sheet = r.caption !== from.caption ? sheetFromCaption(r.caption) : null
      if (inEditor()) {
        editorBridge.current.applyDesign(r.design, sheet)
        return notify(t('Nueva versión aplicada. Revísala y guarda, programa o publica.'))
      }
      const image = await renderToDataURL(r.design)
      const post = postsRef.current.find((x) => x.id === p.id)
      if (!post || !['draft', 'scheduled', 'failed'].includes(post.status)) throw new Error(t('Esa publicación ya no se puede cambiar.'))
      const maxLen = Math.min(...(post.platforms.length ? post.platforms : ['instagram']).map((x) => PLATFORMS[x].limit))
      const caption = sheet ? composeCaption(sheet) : post.caption
      if (caption.length > maxLen) throw new Error(t('El texto supera el límite de {n} caracteres', { n: maxLen }))
      const text = sheet ? { sheet, caption } : {}
      savePost({ ...post, design: r.design, format: r.design.format, image, ...text })
      patchWip({ design: r.design, ...text })
      return notify(t('✨ Guardé la nueva versión de la publicación.'))
    } catch (e) { return notify(e.message, 'err') }
  }

  const [closing, setClosing] = useState(false)
  const close = () => { if (closing) return; setClosing(true); setTimeout(onClose, 220) }
  useEffect(() => {
    // Con la imagen ampliada, Esc cierra solo la imagen (lo maneja ImageZoom)
    const k = (e) => { if (e.key === 'Escape' && !zoom && !swapping && !quick) close() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  const acc = accounts[tab]
  const h = acc?.username || session?.name || 'globalzion'
  const when = fmtDate(p.publishedAt || p.scheduledAt || p.createdAt)
  const prov = acc?.provider ? EMAIL_PROVIDERS.find((e) => e.id === acc.provider)?.name : ''
  const props = { p, h, vurl, when }
  const r = p.results?.[tab]

  return createPortal(
    <div className={'modal-bg pm-bg' + (closing ? ' out' : '')} onClick={close}>
      <div className="modal post-modal" onClick={(e) => e.stopPropagation()}>
        <div className="row between">
          <div className="sim-tabs">{p.platforms.map((x) => (
            <button key={x} className={'chip' + (tab === x ? ' on' : '')} onClick={() => setTab(x)}><PlatformLogo id={x} size={16} /> {PLATFORMS[x].name}</button>
          ))}</div>
          <div className="row pv-end"><StatusTag s={p.status} /><button className="icon-btn pv-x" onClick={close} title={t('Cerrar')} aria-label={t('Cerrar')}><Icon name="x" size={20} /></button></div>
        </div>
        <div className="sim-stage" onClick={openZoom}>
          {tab === 'instagram' && <Instagram {...props} onSwap={canSwap ? () => setSwapping(true) : undefined} onMix={canSwap ? changeSong : undefined} />}
          {tab === 'tiktok' && <TikTok {...props} />}
          {tab === 'facebook' && <Facebook {...props} />}
          {tab === 'twitter' && <X {...props} />}
          {tab === 'linkedin' && <LinkedIn {...props} />}
          {tab === 'youtube' && <YouTube {...props} />}
          {tab === 'whatsapp' && <WhatsApp {...props} />}
          {tab === 'whatsapp-business' && <WhatsApp {...props} biz />}
          {tab === 'email' && <Email {...props} prov={prov} />}
        </div>
        {r && <small className="muted">{r.ok ? '✅' : '❌'} {r.demo ? t('modo demo') : ''}{r.error ? ' ' + r.error : ''}</small>}
        <small className="muted pv-by">
          {p.num && <span className="post-num">#{p.num}</span>}
          {p.author && (
            <span className="pv-author" title={p.author.email}>
              <Avatar session={{ name: p.author.name || '?', picture: p.author.picture || (session?.email === p.author.email ? session.picture : null) }} mode="photo" size={22} />
              {p.author.name} ·
            </span>
          )}
          <span>{t('Simulación de cómo se ve la publicación')}</span>
        </small>
        {(actions || quickReady) && (
          <div className="row">
            {quickReady && <button type="button" className="btn primary sm" onClick={openQuick}>⚡ {t('Edición rápida')}</button>}
            {actions?.(close)}
          </div>
        )}
        {quick && createPortal(<AutoPost initial={quick} onClose={() => setQuick(null)} onGenerated={saveQuick} />, document.body)}
        {swapping && canSwap && <SongPicker post={p} onChange={changeSong} onClose={() => setSwapping(false)} notify={notify} />}
        {zoom && <ImageZoom src={zoom} onClose={() => setZoom(null)} />}
      </div>
    </div>,
    document.body,
  )
}
