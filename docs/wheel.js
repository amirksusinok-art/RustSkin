const normalize = angle => (angle % 360 + 360) % 360;
const notch = 15;
const launch = 610;
const coast = 430;
const brake = 2320;
const duration = launch + coast + brake;
const integratedSpeed = launch / 2 + coast + brake * 0.4;

export const stopAngle = roll => normalize(360 - (roll + 0.5) * 0.36);

function distanceFraction(time) {
  if (time < launch) {
    const t = time / launch;
    return launch * (t ** 3 - t ** 4 / 2) / integratedSpeed;
  }
  if (time < launch + coast) return (launch / 2 + time - launch) / integratedSpeed;
  const t = Math.min(1, (time - launch - coast) / brake);
  const brakingDistance = t - 2 * t ** 3 + 2 * t ** 4 - 0.6 * t ** 5;
  return (launch / 2 + coast + brake * brakingDistance) / integratedSpeed;
}

export async function animateWheel({stage, dial, pointer, start, result, reducedMotion, audio}) {
  const stop = stopAngle(result.roll);
  const distance = 1440 + normalize(stop - start);
  const windup = 150;
  let pulse;
  const showFinal = () => { dial.style.rotate = `${stop}deg`; };
  if (reducedMotion() || document.hidden) {
    showFinal();
    audio.finish(result.won);
    return stop;
  }

  stage.dataset.wheel = 'spin';
  audio.start();
  await new Promise(resolve => {
    let startTime;
    let nextFrame;
    let crossed = Math.floor(start / notch);
    let previousTick = -Infinity;
    function finish() {
      cancelAnimationFrame(nextFrame);
      document.removeEventListener('visibilitychange',onVisibilityChange);
      resolve();
    }
    function onVisibilityChange() {
      if (document.hidden) finish();
    }
    function frame(now) {
      startTime ??= now;
      const elapsed = now - startTime;
      if (!dial.isConnected || reducedMotion() || document.hidden || elapsed >= windup + duration) {
        finish();
        return;
      }
      const time = elapsed - windup;
      const position = time < 0
        ? start - 2.8 * Math.sin(Math.PI * elapsed / windup)
        : start + distance * distanceFraction(time);
      dial.style.rotate = `${position}deg`;

      const index = Math.floor(position / notch);
      if (time > 0 && index > crossed) {
        crossed = index;
        if (now - previousTick > 42) {
          const speed = Math.min(1, Math.max(0, 1 - (time - launch - coast) / brake));
          audio.tick(speed);
          if (!pulse || pulse.playState === 'finished') {
            pulse = pointer.animate([
              { transform: 'rotate(0deg)' },
              { transform: `rotate(${3 + 4 * speed}deg)`, offset: .23 },
              { transform: 'rotate(0deg)' },
            ], { duration: 70, easing: 'ease-out' });
          }
          previousTick = now;
        }
      }
      nextFrame = requestAnimationFrame(frame);
    }
    document.addEventListener('visibilitychange',onVisibilityChange);
    nextFrame = requestAnimationFrame(frame);
  });
  pulse?.cancel();
  showFinal();
  if (dial.isConnected && !document.hidden) audio.finish(result.won);
  return stop;
}

const noiseCache = new WeakMap();
function noiseBuffer(context) {
  if (noiseCache.has(context)) return noiseCache.get(context);
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * .09), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let index = 0; index < data.length; index += 1) data[index] = Math.random() * 2 - 1;
  noiseCache.set(context, buffer);
  return buffer;
}

export function wheelAudio(context, enabled) {
  function click(pitch, intensity, duration = .044) {
    if (!context || !enabled() || context.state !== 'running') return;
    const time = context.currentTime;
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    source.buffer = noiseBuffer(context);
    filter.type = 'bandpass';
    filter.frequency.value = pitch;
    filter.Q.value = 1.9;
    gain.gain.setValueAtTime(intensity, time);
    gain.gain.exponentialRampToValueAtTime(.001, time + duration);
    source.connect(filter).connect(gain).connect(context.destination);
    source.start(time);
    source.stop(time + duration);
  }

  function finish(won) {
    if (!context || !enabled() || context.state !== 'running') return;
    click(520, .075, .08);
    const tones = won ? [392, 523.25, 659.25] : [185, 123.47];
    tones.forEach((frequency, index) => {
      const time = context.currentTime + .045 + index * .055;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(.001, time);
      gain.gain.linearRampToValueAtTime(.067, time + .012);
      gain.gain.exponentialRampToValueAtTime(.001, time + .24);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(time);
      oscillator.stop(time + .24);
    });
  }

  return {
    start: () => click(740, .11, .08),
    tick: speed => click(760 + 560 * speed, .12 - .07 * speed),
    finish,
  };
}
