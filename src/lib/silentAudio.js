// Instagram solo pone música de su catálogo sobre un Reel cuyo archivo sea MP4 y tenga pista de audio.
// Un video editado sin sonido (o un WebM del modo de respaldo del editor) hacía que Instagram respondiera
// «no pudo procesar el archivo». Aquí se asegura el archivo antes de enviarlo: se copian los fotogramas tal cual
// (sin volver a codificar, no pierde calidad) y se agrega una pista de audio en silencio si falta.
const SAMPLE_RATE = 48000

/** Devuelve un Blob MP4 con audio; el mismo Blob si ya lo era. Si no se puede arreglar, devuelve el original. */
export async function ensureAudioTrack(blob) {
  try {
    if (typeof AudioEncoder === 'undefined' || typeof AudioBuffer === 'undefined') return blob
    const mb = await import('mediabunny')
    const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS })
    const video = await input.getPrimaryVideoTrack()
    if (!video) return blob
    const hasAudio = !!(await input.getPrimaryAudioTrack())
    const mime = await input.getMimeType()
    if (hasAudio && /mp4/i.test(mime)) return blob
    // Solo se copia el video cuando ya es H.264 (lo que acepta Instagram); si no, se deja para que lo informe el servidor
    if (video.codec !== 'avc') return blob
    const seconds = await video.computeDuration()

    const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() })
    const vSource = new mb.EncodedVideoPacketSource('avc')
    output.addVideoTrack(vSource, { rotation: video.rotation })
    const aSource = new mb.AudioBufferSource({ codec: 'aac', bitrate: 128e3 })
    output.addAudioTrack(aSource)
    await output.start()
    const config = await video.getDecoderConfig()
    const sink = new mb.EncodedPacketSink(video)
    let first = true
    for await (const packet of sink.packets()) {
      await vSource.add(packet, first ? { decoderConfig: config } : undefined)
      first = false
    }
    // El audio en silencio dura lo mismo que el video, en trozos de 1 s para no ocupar memoria de más
    let left = Math.ceil(seconds)
    while (left > 0) {
      const n = Math.min(left, 10)
      await aSource.add(new AudioBuffer({ length: SAMPLE_RATE * n, sampleRate: SAMPLE_RATE, numberOfChannels: 2 }))
      left -= n
    }
    await output.finalize()
    return new Blob([output.target.buffer], { type: 'video/mp4' })
  } catch (e) {
    console.warn('No se pudo agregar la pista de audio:', e)
    return blob
  }
}
