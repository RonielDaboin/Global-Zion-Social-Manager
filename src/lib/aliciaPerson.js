// Cómo llama Alicia a quien tiene la sesión: la app la usa más de una persona.
const NICKS = { roniel: 'Roni', alejandra: 'Alejandra' } // apodos de quienes pidieron que se les llame así

export function personOf(session) {
  const full = String(session?.name || '').trim()
  const mailbox = String(session?.email || '').split('@')[0].toLowerCase()
  // Un correo no sirve de nombre: de una dirección solo se reconoce a quien tiene apodo
  const known = Object.keys(NICKS).find((k) => mailbox.startsWith(k))
  const first = known || (full.includes('@') || full.toLowerCase() === mailbox ? '' : full.split(/\s+/)[0] || '')
  return { name: first ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : '', nick: NICKS[first.toLowerCase()] || '' }
}
