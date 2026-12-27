import { Box, Image, Text, mount, styles, useGame } from 'longshot/ui';
import { Progress } from 'longshot/ui/kit';

const style = styles({
    panel: { size: { width: 420 }, padding: 12, gap: 6, background: '#161821df', borderRadius: 5 },
    gold: { fontSize: 19, fontWeight: 'bold', color: '#ffe19b' },
    note: { fontSize: 15, color: '#fff5da' },
    battle: { size: { width: 1_040, height: 58 }, translate: { y: -46 }, enter: { opacity: 0, duration: 0.24 } },
    sheet: { position: 'absolute', inset: 0, size: '100%' },
    track: { position: 'absolute', inset: { top: 36, left: 22 }, size: { width: 996, height: 10 } },
    loss: { background: '#d0a95d', transition: { size: { duration: 0.34, delay: 0.16, easing: 'ease-out' } } },
    life: {
        position: 'absolute', inset: { left: 0, top: 0 }, background: '#800d0b',
        border: { top: 1, bottom: 2 }, borderColor: '#510509', transition: { size: 0.08 },
    },
    skip: { position: 'absolute', inset: { right: 22, top: 6 }, color: '#f4e7ca', font: 'game', fontSize: 18 },
    seal: {
        size: { width: 790, height: 108 }, translate: { y: -115 }, alignItems: 'center',
        flexDirection: 'column', justifyContent: 'center', gap: 4, enter: { opacity: 0, duration: 0.22 },
    },
    name: { font: 'game', fontSize: 24, color: '#f6e5b6', letterSpacing: 0.6 },
    instruction: { font: 'game', fontSize: 20, color: '#fffaf0' },
    hold: {
        position: 'absolute', inset: { bottom: 13, left: 165 }, background: '#ffdf8d',
        boxShadow: { blur: 6, color: '#e9a738ce' },
    },
});

const hud = { title: '', hint: '', life: 0, max: 0, charge: 0, margit: false };

/**
 * Render the encounter title with optional health and hint rows.
 *
 * @returns HUD panel, or null when no title is active.
 */
function Duel() {
    const title = useGame(() => hud.title);
    const hint = useGame(() => hud.hint);
    const life = useGame(() => hud.life);
    const max = useGame(() => hud.max);
    const margit = useGame(() => hud.margit);
    const charge = useGame(() => hud.charge);

    if (!title) {
        return null;
    }

    if (margit && max > 0) {
        const fill = { size: { width: Math.round(996 * life / max), height: 10 } };

        return (
            <Box style={style.battle}>
                <Image src="art/omen-bar.png" fit="fill" style={style.sheet} />
                <Box style={style.track}>
                    <Box style={[style.loss, fill]} />
                    <Box style={[style.life, fill]} />
                </Box>
                {hint ? <Text style={style.skip}>{hint}</Text> : null}
            </Box>
        );
    }

    if (margit) {
        return (
            <Box style={style.seal}>
                <Image src="art/omen-seal.png" fit="fill" style={style.sheet} />
                <Text style={style.name}>{title}</Text>
                {hint ? <Text style={style.instruction}>{hint}</Text> : null}
                {charge > 0 ? <Box style={[style.hold, { size: { width: 460 * charge, height: 3 } }]} /> : null}
            </Box>
        );
    }

    return (
        <Box style={style.panel}>
            <Text style={style.gold}>{title}</Text>
            {max > 0 ? <Progress value={life} max={max} tone="danger" /> : null}
            {hint ? <Text style={style.note}>{hint}</Text> : null}
        </Box>
    );
}

mount(<Duel />, { surface: 'hud', region: 'bottom', hideWithGame: true });

export { hud };
