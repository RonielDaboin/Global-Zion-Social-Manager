/**
 * Conversación por voz, como con Siri: escucha, entrega lo dicho, lee la respuesta y vuelve a escuchar.
 * Usa el reconocimiento y las voces del navegador (gratis). Chrome y Edge envían el audio a los servidores
 * de su proveedor para convertirlo en texto; Safari usa el de Apple. Firefox no lo admite.
 *
 * Nunca escucha mientras habla: así no puede oírse a sí misma decir «sí».
 */
const ERRORS = {
    'not-allowed': 'No hay permiso para usar el micrófono. Actívalo en el candado de la barra de direcciones y vuelve a intentarlo.',
    'service-not-allowed': 'Este navegador no permite el reconocimiento de voz. Prueba con Chrome o Edge.',
    'audio-capture': 'No se encontró un micrófono.',
    network: 'El reconocimiento de voz necesita internet y no respondió. Intenta de nuevo.',
    'language-not-supported': 'El navegador no reconoce voz en este idioma.',
};
const FATAL = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];
/** Solo al comienzo de la frase: nombrar a una "Alicia" en medio de una conversación no la activa. */
export const WAKE = /^\s*(?:(oye|hola|hey|ey|ok|okey)[\s,]+)?(ali[csz]ia|ali|hija)(?![a-záéíóúñ])[\s,.:;!¡¿?]*(.*)$/i;
/** Con qué palabras la llamaron: el saludo (oye, hola…) y el nombre (alicia, ali, hija). */
export const wakeWords = (text) => {
    const m = WAKE.exec(text);
    return m ? { greet: (m[1] || '').toLowerCase(), name: m[2].toLowerCase() } : null;
};
const BYE = /^\s*(adi[oó]s|chao|chau|hasta luego|eso es todo|nada m[aá]s|gracias|muchas gracias|det[eé]nte|deja de escuchar|c[aá]llate|silencio|terminar|bye)(\s+ali[csz]ia)?[\s.!]*$/i;
const getCtor = () => {
    if (typeof window === 'undefined')
        return null;
    const w = window;
    return w.SpeechRecognition || w.webkitSpeechRecognition || null;
};
export const voiceSupported = () => !!getCtor();
/** iPhone y iPad (el iPad se presenta como Mac, pero con pantalla táctil). */
export const isIOS = () => typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
/** En iPhone la escucha continua no es fiable: ahí no se ofrece «Oye Alicia». */
export const wakeSupported = () => voiceSupported() && !isIOS();
/** App añadida a la pantalla de inicio: en iPhone el reconocimiento de voz de Safari no funciona ahí. */
const isStandalone = () => typeof navigator !== 'undefined' && (navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches);
const TAP_AGAIN = 'Toca el micrófono para seguir hablando.';
/** Mensaje de un error de reconocimiento, con las pistas propias de iPhone. */
const errorText = (code, auto) => {
    if (isIOS()) {
        if (auto && code !== 'no-speech' && code !== 'aborted')
            return TAP_AGAIN; // iPhone solo deja encender el micrófono con un toque
        if (code === 'service-not-allowed' || code === 'not-allowed') {
            return isStandalone()
                ? 'En iPhone el dictado no funciona con la app instalada en la pantalla de inicio. Ábrela desde Safari, o toca el micrófono del teclado para dictar.'
                : 'Activa el dictado y el micrófono: Ajustes > General > Teclado > Activar dictado, y Ajustes > Safari > Micrófono > Permitir. También puedes tocar el micrófono del teclado.';
        }
    }
    return ERRORS[code] ?? 'No se pudo reconocer la voz. Intenta de nuevo.';
};
/** Pausa que da por terminada la frase. */
const PAUSE = 1600;
/** Sin oír nada, la conversación se cierra. */
const NOTHING_HEARD = 9000;
const LONGEST = 45_000;
/** Margen para que el navegador cierre la escucha tras pedírselo. */
const CLOSE_GRACE = 1200;
/** Une los resultados. iPhone a veces repite entero lo anterior y lo alarga: ahí vale solo lo último. */
export function joinHeard(parts) {
    const norm = (t) => t.trim().toLowerCase();
    const kept = [];
    for (const part of parts) {
        if (!part.trim())
            continue;
        const last = kept[kept.length - 1];
        if (last !== undefined && norm(part).startsWith(norm(last)))
            kept[kept.length - 1] = part;
        else
            kept.push(part);
    }
    return kept.join('').replace(/\s+/g, ' ').trim();
}
/** Quita emojis, enlaces y símbolos que no deben leerse. */
export const speakable = (text) => text
    .replace(/https?:\/\/(www\.)?([^\s/]+)\S*/g, '$2')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[«»"*_#•]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
/** Chrome corta las lecturas largas: se leen por frases. */
export function chunks(text, max = 180) {
    const out = [];
    for (const sentence of speakable(text).split(/(?<=[.!?:;])\s+/)) {
        for (const part of sentence.match(new RegExp(`.{1,${max}}(\\s|$)|\\S+`, 'g')) ?? []) {
            const last = out[out.length - 1];
            if (last && last.length + part.length < max)
                out[out.length - 1] = `${last} ${part.trim()}`;
            else
                out.push(part.trim());
        }
    }
    return out.filter(Boolean);
}
/** Voces femeninas en español habituales en Windows, Edge, Chrome y Apple, en orden de preferencia. */
const PREFERRED = [/catalina/i, /paulina/i, /dalia/i, /salom[eé]/i, /paola/i, /sabina/i, /helena/i, /elvira/i, /m[oó]nica/i, /google espa[nñ]ol/i];
/** Las voces "Natural" (Edge) suenan mucho mejor que las instaladas en el equipo. */
const NATURAL = /natural/i;
const VOICES_WAIT = 2500;
const voicesFor = (lang) => window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2)));
export function pickVoice(lang) {
    const all = voicesFor(lang);
    const natural = all.filter((v) => NATURAL.test(v.name));
    for (const list of [natural, all]) {
        for (const name of PREFERRED) {
            const found = list.find((v) => name.test(v.name));
            if (found)
                return found;
        }
        if (list === natural && natural.length)
            return natural.find((v) => v.lang === lang) ?? natural[0];
    }
    return all.find((v) => v.lang === lang) ?? all[0] ?? null;
}
let waiting = null;
/**
 * El navegador carga las voces después de abrir la página, y las naturales llegan al final: sin esperarlas,
 * la primera frase sale con la voz básica. Se espera una sola vez y con un máximo.
 */
export function voicesReady(lang) {
    const synth = window.speechSynthesis;
    if (!synth)
        return Promise.resolve();
    const hasNatural = () => voicesFor(lang).some((v) => NATURAL.test(v.name));
    if (hasNatural())
        return Promise.resolve();
    waiting ??= new Promise((resolve) => {
        const done = () => {
            window.clearTimeout(limit);
            synth.removeEventListener?.('voiceschanged', check);
            resolve();
        };
        const check = () => hasNatural() && done();
        // En navegadores sin voces naturales se sigue con la que haya.
        const limit = window.setTimeout(done, VOICES_WAIT);
        synth.addEventListener?.('voiceschanged', check);
    });
    return waiting;
}
/** Un solo texto para la voz natural (cada audio gasta cupo), cortado en una frase completa si es muy largo. */
export function spokenText(texts, max = 700) {
    const all = texts.map(speakable).filter(Boolean).join(' ');
    if (all.length <= max)
        return all;
    const more = ' El resto está en pantalla.';
    const head = all.slice(0, max - more.length);
    const cut = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '));
    // Si se está pidiendo confirmación, la orden que hay que decir va al final y no puede perderse.
    const order = /Para confirmar di:[^]*$/.exec(all)?.[0];
    const tail = order ? ` ${order}` : more;
    return `${all.slice(0, cut > 100 ? cut + 1 : max - tail.length).slice(0, max - tail.length)}${tail}`;
}
export function createVoice(handlers) {
    let phase = 'off';
    let rec = null;
    let wakeOn = false;
    /** Cambia cada vez que se interrumpe: lo que venía en camino se descarta. */
    let turn = 0;
    let restart = 0;
    let quickEnds = 0;
    let silence = null;
    let audio = null;
    /** El audio solo se puede activar desde un toque del usuario. */
    const unlockAudio = () => {
        const Ctor = window.AudioContext;
        if (!Ctor)
            return;
        const first = !audio;
        audio ??= new Ctor();
        void audio.resume().catch(() => { });
        if (!first)
            return;
        // En iPhone hay que reproducir algo (aquí, silencio) dentro del toque para habilitarlo.
        try {
            const source = audio.createBufferSource();
            source.buffer = audio.createBuffer(1, 1, 22_050);
            source.connect(audio.destination);
            source.start();
        }
        catch {
            /* el navegador no lo necesita */
        }
    };
    /** Espera a que el audio esté realmente activo (puede quedar suspendido o interrumpido). */
    async function audioReady() {
        if (!audio)
            return false;
        if (audio.state !== 'running') {
            await Promise.race([audio.resume().catch(() => { }), new Promise((done) => window.setTimeout(done, 1500))]);
        }
        return audio.state === 'running';
    }
    /** Reproduce la voz natural. Devuelve false si no se pudo y hay que usar la del navegador. */
    async function play(data, mine) {
        if (!(await audioReady()) || !audio)
            return false;
        let buffer;
        try {
            buffer = await audio.decodeAudioData(data.slice(0));
        }
        catch {
            return false;
        }
        if (turn !== mine)
            return true;
        await new Promise((resolve) => {
            const source = audio.createBufferSource();
            source.buffer = buffer;
            source.connect(audio.destination);
            let done = false;
            const finish = () => {
                if (done)
                    return;
                done = true;
                window.clearTimeout(limit);
                try {
                    source.stop();
                }
                catch {
                    /* ya había terminado */
                }
                resolve();
            };
            const limit = window.setTimeout(finish, buffer.duration * 1000 + 2000);
            silence = finish;
            source.onended = finish;
            set('speaking');
            source.start();
        });
        return true;
    }
    const set = (next) => {
        phase = next;
        handlers().onPhase(next);
    };
    /** Temporizadores de la escucha en curso. */
    let stopTimers = () => { };
    const closeMic = () => {
        window.clearTimeout(restart);
        stopTimers();
        const current = rec;
        rec = null;
        current?.abort();
    };
    const closeSpeaker = () => {
        window.speechSynthesis?.cancel();
        silence?.();
    };
    /** Fuera de una conversación: espera «Oye Alicia» si está encendido y la pestaña a la vista. */
    const rest = () => {
        closeMic();
        handlers().onHeard('');
        if (wakeOn && !document.hidden && wakeSupported())
            listenWake();
        else
            set('off');
    };
    const open = (continuous) => {
        const r = new (getCtor())();
        r.lang = handlers().lang();
        r.interimResults = true;
        r.continuous = continuous;
        rec = r;
        return r;
    };
    const begin = (r) => {
        try {
            r.start();
            return true;
        }
        catch {
            rec = null;
            return false;
        }
    };
    function listenWake() {
        closeMic();
        const r = open(true);
        const startedAt = Date.now();
        r.onresult = (e) => {
            if (rec !== r)
                return;
            for (let i = e.resultIndex; i < e.results.length; i++) {
                if (!e.results[i].isFinal)
                    continue;
                const match = WAKE.exec(e.results[i][0].transcript);
                if (!match)
                    continue;
                closeMic();
                handlers().onWake();
                const request = match[3].trim();
                if (request.length > 2)
                    void handle(request);
                else
                    void reply([handlers().wakeReply(e.results[i][0].transcript)], ++turn);
                return;
            }
        };
        r.onerror = (e) => {
            if (rec !== r || !FATAL.includes(e.error))
                return;
            wakeOn = false;
            rec = null;
            set('off');
            handlers().onError(ERRORS[e.error]);
            handlers().onWakeOff();
        };
        r.onend = () => {
            if (rec !== r)
                return;
            rec = null;
            // El navegador corta la escucha cada cierto rato: se retoma, más espaciado si falla seguido.
            quickEnds = Date.now() - startedAt < 1500 ? quickEnds + 1 : 0;
            restart = window.setTimeout(() => {
                if (wakeOn && phase === 'wake' && !document.hidden)
                    listenWake();
            }, Math.min(300 + quickEnds * 2000, 15_000));
        };
        set('wake');
        if (!begin(r))
            restart = window.setTimeout(() => wakeOn && phase === 'wake' && listenWake(), 3000);
    }
    /** `auto`: se enciende solo tras una respuesta (sin que la persona toque nada). */
    function listenCommand(auto = false) {
        closeMic();
        const r = open(false);
        const startedAt = Date.now();
        let heard = '';
        let failed = false;
        let closed = false;
        /** Entrega lo escuchado una sola vez. */
        const deliver = () => {
            if (closed || rec !== r)
                return;
            closed = true;
            closeMic();
            // Silencio: termina la conversación.
            if (heard && !failed)
                void handle(heard);
            else if (auto && isIOS() && !failed && Date.now() - startedAt < 3000) {
                // iPhone cerró el micrófono al instante: no se enciende sin un toque
                rest();
                handlers().onError(TAP_AGAIN);
            }
            else
                rest();
        };
        /** Cierra la escucha; si el navegador no avisa que terminó, se sigue igual. */
        const finish = () => {
            if (closed || rec !== r)
                return;
            try {
                r.stop();
            }
            catch {
                /* ya estaba cerrada */
            }
            window.clearTimeout(pause);
            pause = window.setTimeout(deliver, CLOSE_GRACE);
        };
        // No se depende de que el navegador note la pausa: en iPhone puede no cerrar nunca.
        let pause = window.setTimeout(finish, NOTHING_HEARD);
        const longest = window.setTimeout(finish, LONGEST);
        stopTimers = () => {
            window.clearTimeout(pause);
            window.clearTimeout(longest);
        };
        handlers().onHeard('');
        r.onresult = (e) => {
            if (rec !== r)
                return;
            const text = joinHeard(Array.from(e.results, (x) => x[0].transcript));
            // El mismo texto repetido no cuenta como que se sigue hablando.
            if (!text || text === heard)
                return;
            heard = text;
            handlers().onHeard(heard);
            window.clearTimeout(pause);
            pause = window.setTimeout(finish, PAUSE);
        };
        r.onerror = (e) => {
            if (rec !== r || e.error === 'aborted' || e.error === 'no-speech')
                return;
            failed = true;
            handlers().onError(errorText(e.error, auto));
            finish();
        };
        r.onend = deliver;
        set('listening');
        if (!begin(r)) {
            handlers().onError(auto && isIOS() ? TAP_AGAIN : 'No se pudo reconocer la voz. Intenta de nuevo.');
            closeMic();
            rest();
        }
    }
    function say(text, mine) {
        return new Promise((resolve) => {
            if (!window.speechSynthesis || turn !== mine)
                return resolve();
            const u = new SpeechSynthesisUtterance(text);
            u.lang = handlers().lang();
            u.voice = pickVoice(u.lang);
            u.rate = 1.05;
            let done = false;
            const finish = () => {
                if (done)
                    return;
                done = true;
                window.clearTimeout(limit);
                resolve();
            };
            // Algunos navegadores no avisan que terminaron: no se queda esperando para siempre.
            const limit = window.setTimeout(finish, 4000 + text.length * 110);
            silence = finish;
            u.onend = finish;
            u.onerror = finish;
            window.speechSynthesis.speak(u);
        });
    }
    /** Dice las frases: con la voz natural si hay, y si no con la del navegador. */
    async function speak(texts, mine) {
        const whole = spokenText(texts);
        if (!whole)
            return;
        set('working'); // mientras llega el audio
        // Si el audio no se puede reproducir, no se pide la voz: no se gasta cupo para nada.
        const data = (await audioReady())
            ? await handlers()
                .synthesize(whole)
                .catch(() => null)
            : null;
        if (turn !== mine)
            return;
        if (data && (await play(data, mine)))
            return;
        if (turn !== mine)
            return;
        set('speaking');
        await voicesReady(handlers().lang());
        for (const part of texts.flatMap((t) => chunks(t))) {
            if (turn !== mine)
                return;
            await say(part, mine);
        }
    }
    /** Lee las frases y después vuelve a escuchar. */
    async function reply(texts, mine) {
        closeMic();
        handlers().onHeard('');
        await speak(texts, mine);
        if (turn === mine)
            listenCommand(true);
    }
    async function handle(text) {
        const mine = ++turn;
        closeMic();
        handlers().onHeard(text);
        // La despedida termina sin hablar: no vale la pena gastar un audio del cupo.
        if (BYE.test(text))
            return rest();
        set('working');
        let answer = [];
        try {
            answer = await handlers().onCommand(text);
        }
        catch (e) {
            answer = [e.message];
        }
        if (turn === mine)
            await reply(answer, mine);
    }
    const onVisibility = () => {
        if (document.hidden) {
            // Con la pestaña oculta no se escucha.
            turn++;
            closeSpeaker();
            closeMic();
            set('off');
        }
        else if (phase === 'off')
            rest();
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Se piden las voces al abrir para que estén cargadas cuando toque hablar.
    void voicesReady(handlers().lang());
    return {
        /** Empieza una conversación (botón del micrófono). Si está hablando, la interrumpe y escucha. */
        talk() {
            if (!getCtor())
                return handlers().onError('Este navegador no permite hablar con Alicia. Usa Chrome, Edge o Safari.');
            turn++;
            closeSpeaker();
            unlockAudio();
            // Una lectura vacía desde el toque habilita la voz en los navegadores que lo exigen.
            window.speechSynthesis?.speak(new SpeechSynthesisUtterance(''));
            listenCommand();
        },
        /** Termina la conversación. */
        stop() {
            turn++;
            closeSpeaker();
            rest();
        },
        setWake(on) {
            if (on === wakeOn)
                return;
            wakeOn = on;
            quickEnds = 0;
            if (phase === 'off' || phase === 'wake')
                rest();
        },
        destroy() {
            turn++;
            wakeOn = false;
            document.removeEventListener('visibilitychange', onVisibility);
            closeSpeaker();
            closeMic();
            void audio?.close().catch(() => { });
        },
    };
}
