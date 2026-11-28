// Mezcla entre el sonido original de un video y la música de Instagram. Sin dependencias, para poder probarla aparte.
// En `igMusic`: `volume` es la música y `videoVolume` el video (1 a 100, lo que admite la publicación);
// `off` publica sin la canción, pero la conserva por si se quiere volver a usar.

const clamp = (v) => Math.min(100, Math.max(1, Math.round(v)))
const DEFAULT_MIX = { volume: 80, videoVolume: 100 }

export const audioMode = (m) => (m.off ? 'original' : m.videoVolume <= 1 ? 'music' : 'mix')

/** Posición de la barra: 1 casi todo original, 50 los dos a tope, 99 casi todo música. */
export const balanceOf = ({ volume, videoVolume }) => Math.min(99, Math.max(1, Math.round(
  volume >= videoVolume ? 100 - (videoVolume / volume) * 50 : (volume / videoVolume) * 50,
)))

/** El sonido que manda queda al 100 % y el otro baja. */
export const withBalance = (m, b) => ({ ...m, volume: b >= 50 ? 100 : clamp(b * 2), videoVolume: b <= 50 ? 100 : Math.max(2, clamp((100 - b) * 2)) })

export function withMode(m, mode) {
  // La mezcla se recuerda para recuperarla al volver a «Los dos»
  const mix = audioMode(m) === 'mix' ? { volume: m.volume, videoVolume: m.videoVolume } : m.mix || DEFAULT_MIX
  if (mode === 'original') return { ...m, ...mix, mix, off: true }
  if (mode === 'music') return { ...m, mix, off: false, volume: 100, videoVolume: 1 }
  return { ...m, ...mix, mix, off: false }
}

/** La canción que realmente va en la publicación, o null. */
export const activeMusic = (post) => (post?.igMusic && !post.igMusic.off ? post.igMusic : null)
