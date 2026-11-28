// Sonido de un video con música de Instagram: solo el original, solo la música o los dos, dando más fuerza a uno.
import { audioMode, balanceOf, withBalance, withMode } from '../lib/audioMix.js'
import { t, useLang } from '../lib/i18n.jsx'

const MODES = [['original', '🎬', 'Solo original'], ['mix', '🎧', 'Los dos'], ['music', '🎵', 'Solo música']]
const NOTES = {
  original: 'Se publica solo con el sonido de tu video, sin la canción.',
  music: 'Suena la canción y el sonido de tu video queda al mínimo (1%).',
}

export default function AudioMix({ music, onChange }) {
  useLang()
  const mode = audioMode(music)
  return (
    <div className="amix">
      <div className="amix-modes" role="group" aria-label={t('Sonido del video')}>
        {MODES.map(([id, icon, label]) => (
          <button key={id} type="button" className={mode === id ? 'on' : ''} aria-pressed={mode === id} onClick={() => { if (mode !== id) onChange(withMode(music, id)) }}>
            <span aria-hidden="true">{icon}</span> {t(label)}
          </button>
        ))}
      </div>
      {mode === 'mix' ? (
        <div className="amix-balance">
          <div>
            <span>🎬 {t('Original')} <b>{music.videoVolume}%</b></span>
            <span>🎵 {t('Música')} <b>{music.volume}%</b></span>
          </div>
          <input type="range" min="1" max="99" value={balanceOf(music)} aria-label={t('Balance entre el sonido original y la música')}
            aria-valuetext={`${t('Original')} ${music.videoVolume}%, ${t('Música')} ${music.volume}%`}
            onChange={(e) => onChange(withBalance(music, Number(e.target.value)))} />
          <small>{t('Desliza hacia el sonido que quieras que tenga más fuerza.')}</small>
        </div>
      ) : <small className="amix-note">{t(NOTES[mode])}</small>}
    </div>
  )
}
