import { useEffect, useRef, useState } from 'react';
import { createVoice, voiceSupported, wakeSupported } from './voiceEngine.js';
const WAKE_KEY = 'gz_alicia_wake';
const readWake = () => {
    if (!wakeSupported())
        return false;
    try {
        return localStorage.getItem(WAKE_KEY) === '1';
    }
    catch {
        return false;
    }
};
export function useVoice(options) {
    const [phase, setPhase] = useState('off');
    const [heard, setHeard] = useState('');
    const [wake, setWakeState] = useState(readWake);
    const latest = useRef(options);
    latest.current = options;
    const engine = useRef(null);
    const setWake = (on) => {
        setWakeState(on);
        try {
            localStorage.setItem(WAKE_KEY, on ? '1' : '0');
        }
        catch {
            /* almacenamiento bloqueado */
        }
        engine.current?.setWake(on);
    };
    useEffect(() => {
        const voice = createVoice(() => ({
            lang: () => latest.current.lang,
            onPhase: setPhase,
            onHeard: setHeard,
            synthesize: (text) => latest.current.synthesize(text),
            wakeReply: (heard) => latest.current.wakeReply(heard),
            onCommand: (text) => latest.current.onCommand(text),
            onWake: () => latest.current.onWake(),
            onError: (message) => latest.current.onError(message),
            onWakeOff: () => setWake(false),
        }));
        engine.current = voice;
        voice.setWake(readWake());
        return () => voice.destroy();
    }, []);
    return {
        supported: voiceSupported(),
        wakeSupported: wakeSupported(),
        phase,
        heard,
        wake,
        setWake,
        /** En conversación (no solo esperando «Oye Alicia»). */
        active: phase === 'listening' || phase === 'working' || phase === 'speaking',
        talk: () => engine.current?.talk(),
        stop: () => engine.current?.stop(),
    };
}
