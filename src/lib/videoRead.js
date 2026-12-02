// Lectura de videos con WebCodecs (mediabunny) cuando el reproductor del navegador no puede (o no avanza).
// Pasa sobre todo en iPhone, donde un <video> fuera de pantalla no carga fotogramas y nunca avisa que terminó de buscar.
const open = async (file) => {
  const mb = await import('mediabunny')
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track || !(await track.canDecode())) throw new Error('sin decodificador')
  const duration = (await input.computeDuration()) || 0
  return { mb, track, duration }
}

const jpeg = (source, w, h, quality) => {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  c.getContext('2d').drawImage(source, 0, 0, w, h)
  return c.toDataURL('image/jpeg', quality)
}

/** { duration, width, height, cover, coverTime } como lo entrega readVideo; lanza error si no se puede decodificar. */
export async function readVideoFallback(file, second = 1) {
  const { mb, track, duration } = await open(file)
  const k = Math.min(1, 1080 / Math.max(track.displayWidth, track.displayHeight))
  const w = Math.max(2, Math.round(track.displayWidth * k)), h = Math.max(2, Math.round(track.displayHeight * k))
  const sink = new mb.CanvasSink(track, { width: w, height: h, fit: 'fill' })
  const at = Math.min(second, Math.max(0, duration - 0.1))
  const frame = (await sink.getCanvas(at)) || (await sink.getCanvas(0))
  if (!frame) throw new Error('sin fotogramas')
  return { duration, width: track.displayWidth, height: track.displayHeight, cover: jpeg(frame.canvas, w, h, 0.8), coverTime: frame.timestamp }
}

/** `n` fotogramas repartidos por el video (JPEG reducido); lista vacía si no se puede. */
export async function framesFallback(file, n = 6, max = 512) {
  try {
    const { mb, track, duration } = await open(file)
    if (!duration) return []
    const k = Math.min(1, max / Math.max(track.displayWidth, track.displayHeight))
    const w = Math.max(2, Math.round(track.displayWidth * k)), h = Math.max(2, Math.round(track.displayHeight * k))
    const sink = new mb.CanvasSink(track, { width: w, height: h, fit: 'fill' })
    const out = []
    for (let i = 0; i < n; i++) {
      const f = await sink.getCanvas(Math.min(duration - 0.05, (duration * (i + 0.5)) / n))
      if (f) out.push(jpeg(f.canvas, w, h, 0.7))
    }
    return out
  } catch { return [] }
}
