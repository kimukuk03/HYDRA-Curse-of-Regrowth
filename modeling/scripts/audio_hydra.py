"""
audio_hydra.py - synthesizes every sound of HYDRA: CURSE OF REGROWTH (Agent E).

Everything is generated here from oscillators, noise, FFT filters, envelopes and FM. No samples, no downloads.
Needs only numpy (Blender's bundled python has it) and ffmpeg on PATH:

  "C:\\Program Files\\Blender Foundation\\Blender 5.3\\5.3\\python\\bin\\python.exe" modeling/scripts/audio_hydra.py
  ... audio_hydra.py sever seal        # only the named files
  ... audio_hydra.py sfx | music

Levels: see TIERS / TIER_OF near the end (loudness-matched per tier, not peak-normalised).

Output: assets/sounds/hydra/<name>.mp3
"""
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

SR = 44100
ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "assets" / "sounds" / "hydra"
TAU = 2 * np.pi
rng = np.random.default_rng(7012)


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def n_(d):
    return int(round(d * SR))


def tt(d):
    return np.arange(n_(d)) / SR


def ph(f):
    return TAU * np.cumsum(f) / SR


def glide(f0, f1, d, curve=1.0):
    return f0 * (f1 / f0) ** (np.linspace(0, 1, n_(d)) ** curve)


def saw(p):
    return 2 * ((p / TAU) % 1) - 1


def white(n):
    return rng.uniform(-1, 1, n)


def pk(x, level=1.0):
    m = np.max(np.abs(x))
    return x * (level / m) if m > 0 else x


def env(d, a=0.005, tau=0.3, hold=0.0):
    """attack - hold - exponential decay"""
    t = tt(d)
    e = np.minimum(1, t / max(a, 1e-4))
    dec = np.exp(-np.maximum(0, t - a - hold) / tau)
    return e * dec


def fade(x, a=0.004, r=0.02):
    n = len(x)
    na, nr = min(n // 2, n_(a)), min(n // 2, n_(r))
    y = x.copy()
    if na > 0:
        y[:na] *= np.linspace(0, 1, na)
    if nr > 0:
        y[-nr:] *= np.linspace(1, 0, nr)
    return y


def filt(x, lo=None, hi=None, order=2):
    """zero-phase Butterworth-shaped band filter through the FFT. lo = high-pass corner, hi = low-pass corner."""
    n = len(x)
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    g = np.ones_like(f)
    if hi is not None:
        g *= 1 / np.sqrt(1 + (f / hi) ** (2 * order))
    if lo is not None:
        g *= 1 / np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** (2 * order))
    return np.fft.irfft(X * g, n)


def bp(x, fc, q=4.0, order=2):
    bw = fc / q
    return filt(x, lo=max(20, fc - bw / 2), hi=fc + bw / 2, order=order)


def sweepfilt(x, f0, f1, q=3.0, steps=10, curve=1.0):
    """band-pass whose centre glides f0 -> f1: crossfade of static filters"""
    n = len(x)
    pos = np.linspace(0, 1, n) ** curve * (steps - 1)
    out = np.zeros(n)
    for i in range(steps):
        fc = f0 * (f1 / f0) ** (i / (steps - 1))
        w = np.clip(1 - np.abs(pos - i), 0, 1)
        out += bp(x, fc, q) * w
    return out


def lfo_noise(n, rate):
    """smooth random curve in -1..1 changing about `rate` times per second"""
    k = max(2, int(n / SR * rate) + 2)
    pts = rng.uniform(-1, 1, k)
    return np.interp(np.linspace(0, k - 1, n), np.arange(k), pts)


def reverb(x, seconds=1.2, mix=0.25, bright=4000, tail=True):
    m = n_(seconds)
    ir = white(m) * np.exp(-np.arange(m) / (m / 5.0))
    ir = filt(ir, lo=150, hi=bright)
    ir /= np.sqrt(np.sum(ir ** 2))
    L = len(x) + m
    wet = np.fft.irfft(np.fft.rfft(x, L) * np.fft.rfft(ir, L), L)
    dry = np.concatenate([x, np.zeros(m)])
    y = dry + wet * mix
    return y if tail else y[: len(x)]


def place(buf, x, at, gain=1.0):
    i = n_(at)
    j = min(len(buf), i + len(x))
    if j > i:
        buf[i:j] += x[: j - i] * gain


def drive(x, amt=2.0):
    return np.tanh(x * amt) / np.tanh(amt)


# ---------------------------------------------------------------------------
# building blocks
# ---------------------------------------------------------------------------
def roar(d, f0=95, f1=70, rough=0.7, bright=1.0, formants=((420, 5), (950, 5), (2300, 4)), breath=0.35):
    """a big animal voice: jittery saw + sub, rough amplitude growl, moving formants, breath noise"""
    n = n_(d)
    f = glide(f0, f1, d) * (1 + 0.06 * lfo_noise(n, 9) + 0.02 * lfo_noise(n, 40))
    p = ph(f)
    src = saw(p) + 0.6 * saw(p * 0.5 + 1.0) + 0.4 * saw(p * 1.005)
    growl = 1 - rough * (0.5 + 0.5 * np.sin(ph(np.full(n, 31.0) * (1 + 0.3 * lfo_noise(n, 5)))))
    src = src * growl + breath * white(n)
    out = filt(src, hi=260) * 0.9
    drift = 1 + 0.25 * lfo_noise(n, 2)
    for i, (fc, q) in enumerate(formants):
        out += sweepfilt(src, fc * 0.8, fc * (1.25 if i % 2 == 0 else 0.7), q=q, steps=6) * (0.9 / (i + 1)) * bright * drift
    return drive(pk(out), 2.6)


def beast(d, f0, f1, env_, formants, fry=(26, 34), breath=0.8, jitter=0.12, sub=0.7, bright=3.0, seed=1):
    """Phase 36: a big throat. Irregular glottal pulses (every period has its own length and strength, some are
    skipped), amplitude fry at an irregular 25-40 Hz, turbulent noise gated by the pulses, formants that open and close
    with the mouth, a chest band, a sub fry. Loudness follows `env_` (len d); the pitch falls f0 -> f1."""
    r = np.random.default_rng(3600 + seed)
    n = n_(d)
    tr = np.linspace(0, 1, n)
    f = glide(f0, f1, d) * (1 + 0.07 * lfo_noise(n, 5))
    src = np.zeros(n + n_(0.05))
    puff = np.zeros(n + n_(0.05))
    i = 0
    while i < n - 2:
        period = SR / f[i] * (1 + jitter * r.uniform(-1, 1))
        m = max(8, int(period))
        g = r.uniform(0.55, 1.0) * (0.25 if r.random() < 0.12 else 1.0)
        k = np.arange(m)
        src[i:i + m] += g * (1 - k / m) ** 3 * (1 - np.exp(-k / 6.0))
        puff[i:i + m] += g * np.exp(-k / (0.35 * m))
        i += m
    src, puff = src[:n], puff[:n]
    src = src - np.mean(src)
    rate = fry[0] + (fry[1] - fry[0]) * (0.5 + 0.5 * lfo_noise(n, 6))
    fr = (0.5 + 0.5 * np.sin(ph(rate) + 1.5 * lfo_noise(n, 11))) ** 1.6
    depth = 0.45 + 0.4 * (0.5 + 0.5 * lfo_noise(n, 3))
    am = 1 - depth * fr
    air = white(n) * (0.35 + 0.65 * puff)
    x = (src * 1.6 + breath * filt(air, lo=90, hi=5200) * 0.45) * am
    out = filt(x, lo=38, hi=230, order=2) * 0.8
    for fa, fb, q, g in formants:
        out += sweepfilt(x, fa, fb, q=q, steps=9, curve=0.5) * g * bright
    s_ = np.sin(ph(f * 0.5) + 2.0 * lfo_noise(n, 8)) * am
    out += sub * 0.2 * filt(s_, lo=36, hi=120)
    out = drive(pk(out) * env_, 3.2)
    # the breath that is left when the voice is gone
    out += 0.16 * breath * pk(filt(white(n), lo=180, hi=1800)) * np.clip(env_, 0, 1) * tr
    return pk(out)


def early(x, gains=((0.031, 0.34), (0.047, 0.27), (0.073, 0.2), (0.11, 0.14))):
    """early reflections of the stone sanctuary, darker than the direct sound"""
    y = np.concatenate([x, np.zeros(n_(0.13))])
    dark = filt(x, hi=1600)
    for at, g in gains:
        place(y, dark, at, g)
    return y


def swell(d, a, hold, tau):
    t = tt(d)
    return np.minimum(1, t / a) ** 0.8 * np.exp(-np.maximum(0, t - a - hold) / tau)


def squelch(d, density=60, lo=250, hi=2600, seed=None):
    """wet flesh: irregular noise grains + low gurgle"""
    r = np.random.default_rng(seed) if seed is not None else rng
    n = n_(d)
    out = np.zeros(n)
    t = 0.0
    while t < d - 0.02:
        g = r.uniform(0.006, 0.035)
        m = n_(g)
        grain = r.uniform(-1, 1, m) * np.hanning(m)
        fc = r.uniform(lo, hi)
        grain = bp(np.concatenate([grain, np.zeros(256)]), fc, q=r.uniform(1.5, 4))
        place(out, grain, t, r.uniform(0.3, 1.0))
        t += r.exponential(1.0 / density)
    gurgle = filt(white(n), lo=60, hi=420) * (0.5 + 0.5 * lfo_noise(n, 28)) ** 2
    return pk(out + 1.4 * gurgle)


def thump(d=0.5, f0=110, f1=38, tau=0.16, click=0.3):
    n = n_(d)
    body = np.sin(ph(glide(f0, f1, d, 0.5))) * env(d, 0.002, tau)
    c = filt(white(n), lo=800, hi=5000) * env(d, 0.001, 0.012) * click
    return body + c


def bell(d, f, partials=((1, 1.0), (2.01, 0.6), (2.76, 0.45), (5.4, 0.25), (8.9, 0.12)), tau=1.2, inharm=0.0):
    t = tt(d)
    out = np.zeros(len(t))
    for i, (r, a) in enumerate(partials):
        fr = f * r * (1 + inharm * i)
        out += a * np.sin(TAU * fr * t + rng.uniform(0, TAU)) * np.exp(-t / (tau / (1 + 0.7 * i)))
    return out * np.minimum(1, t / 0.002)


def whoosh(d, f0, f1, q=2.0, peak=0.4):
    n = n_(d)
    x = sweepfilt(white(n), f0, f1, q=q, steps=8)
    t = np.linspace(0, 1, n)
    e = np.where(t < peak, (t / peak) ** 2, ((1 - t) / (1 - peak)) ** 1.6)
    return pk(x * e)


def crackle(d, rate=120, bright=6000, seed=None):
    r = np.random.default_rng(seed) if seed is not None else rng
    n = n_(d)
    out = np.zeros(n)
    k = int(d * rate)
    idx = r.integers(0, max(1, n - 1), k)
    out[idx] = r.uniform(-1, 1, k) * r.uniform(0.2, 1, k) ** 2
    return pk(filt(out, lo=900, hi=bright))


def shimmer(d, base, ratios=(1, 1.5, 2, 3, 4.02), trem=9.0):
    t = tt(d)
    out = np.zeros(len(t))
    for i, r in enumerate(ratios):
        out += np.sin(TAU * base * r * t + rng.uniform(0, TAU)) * (0.5 + 0.5 * np.sin(TAU * (trem + i * 1.7) * t + i)) / (1 + i * 0.5)
    return out


def zap(d, seed=None):
    """electric: ring-modulated buzz + hard crackle"""
    n = n_(d)
    f = 90 + 60 * lfo_noise(n, 60)
    buzz = np.sign(np.sin(ph(f))) * np.sin(ph(np.full(n, 1900.0) * (1 + 0.4 * lfo_noise(n, 80))))
    return pk(filt(buzz, lo=500, hi=9000) + 1.2 * crackle(d, 900, 10000, seed))


# ---------------------------------------------------------------------------
# sound effects
# ---------------------------------------------------------------------------
def slash_none():
    # clean steel: a short bright "shing" (inharmonic ring) on a thin fast air cut. No lows, no noise tail.
    d = 0.3
    ring = bell(d, 2900, partials=((1, 1.0), (1.47, 0.7), (2.09, 0.55), (2.83, 0.35), (3.9, 0.2)), tau=0.07, inharm=0.004)
    scrape = sweepfilt(white(n_(d)), 3500, 7500, 4.0, 6) * env(d, 0.004, 0.035)
    air = whoosh(0.16, 1400, 4200, 2.5, 0.25)
    x = ring * 0.8 + scrape * 0.55
    place(x, air, 0.0, 0.5)
    return filt(x, lo=900)


def slash_fire():
    # heavy whoosh-roar: long, low, wide. A furnace door swinging past.
    d = 0.62
    n = n_(d)
    body = filt(white(n), lo=50, hi=420) * (0.7 + 0.3 * lfo_noise(n, 18))
    t = np.linspace(0, 1, n)
    e = np.where(t < 0.22, (t / 0.22) ** 1.5, ((1 - t) / 0.78) ** 1.3)
    sweep = sweepfilt(white(n), 180, 1100, 1.2, 8, 0.7)
    growl = roar(d, 120, 62, rough=0.8, bright=0.5, breath=0.5)
    x = (pk(body) * 1.2 + pk(sweep) * 0.9 + growl * 0.55) * e + 0.3 * crackle(d, 200, 3800, 3) * env(d, 0.05, 0.3)
    x += 0.9 * np.concatenate([thump(0.3, 95, 40, 0.12, 0.0), np.zeros(n - n_(0.3))])
    return filt(drive(pk(x), 2.2), hi=4200)


def slash_ice():
    # thin glassy zip: very short, only highs, a rising glass tone and two tiny tinks.
    d = 0.22
    f = glide(3200, 9500, d, 0.6)
    zip_ = (np.sin(ph(f)) + 0.4 * np.sin(ph(f * 1.503))) * env(d, 0.002, 0.045)
    x = zip_ * 0.8 + 0.35 * whoosh(d, 6000, 12000, 5.0, 0.15)
    place(x, bell(0.14, 5270, partials=((1, 1.0), (2.76, 0.4)), tau=0.035), 0.05, 0.6)
    place(x, bell(0.1, 7040, partials=((1, 1.0), (2.4, 0.3)), tau=0.025), 0.1, 0.45)
    return filt(x, lo=2400)


def slash_lightning():
    # snap-crackle: one hard crack, then a stutter of electric bursts. Mid-band buzz, nothing tonal.
    d = 0.36
    n = n_(d)
    x = np.zeros(n)
    place(x, filt(white(n_(0.03)), lo=1500) * env(0.03, 0.0003, 0.006), 0.0, 1.4)
    z = zap(d, 5)
    t = tt(d)
    gate = np.zeros(n)
    for at, ln in ((0.0, 0.05), (0.075, 0.035), (0.13, 0.045), (0.2, 0.025), (0.255, 0.03)):
        gate += ((t >= at) & (t < at + ln)).astype(float) * (1.0 - at * 2.2)
    x += z * gate * 0.9
    x += 0.5 * np.sign(np.sin(TAU * 118 * t)) * np.sin(TAU * 620 * t) * gate * 0.5
    return filt(x, lo=350, hi=11000)


# Phase 27 stance wind-ups. Each one is exactly as long as that blade's wind-up (src/player: none 0.35 s, fire 0.65,
# frost 0.20, storm 0.40) and RISES all the way to its last sample, so it resolves into the slash sound at the release.
def _rise(n, power=1.6, floor=0.08):
    return np.linspace(floor, 1, n) ** power


def windup_none():
    # steel drawn back: a thin rising air scrape and a faint rising ring. Clean, no lows.
    d = 0.35
    n = n_(d)
    scrape = sweepfilt(white(n), 1300, 5200, 3.5, 7)
    f = glide(1500, 2700, d, 1.3)
    ring = np.sin(ph(f)) + 0.45 * np.sin(ph(f * 1.47))
    return filt(pk(scrape) * 0.8 + ring * 0.3, lo=800) * _rise(n, 1.8)


def windup_fire():
    # slow gathering roar: a furnace drawing breath. Low, wide, crackling, swelling for the whole 0.65 s.
    d = 0.65
    n = n_(d)
    body = filt(white(n), lo=50, hi=380) * (0.7 + 0.3 * lfo_noise(n, 16))
    sweep = sweepfilt(white(n), 160, 900, 1.3, 8, 1.3)
    growl = roar(d, 58, 104, rough=0.85, bright=0.45, breath=0.4)
    x = pk(body) * 1.1 + pk(sweep) * 0.8 + growl * 0.6 + 0.3 * crackle(d, 180, 3600, 17)
    return filt(drive(pk(x * _rise(n, 2.0, 0.05)), 1.8), hi=3800)


def windup_ice():
    # quick glassy draw: 0.2 s, only highs, a glass tone sliding up with one tiny tink at the start.
    d = 0.2
    n = n_(d)
    f = glide(2600, 6400, d, 0.8)
    x = (np.sin(ph(f)) + 0.4 * np.sin(ph(f * 1.503))) * _rise(n, 1.3, 0.15)
    x += 0.3 * pk(sweepfilt(white(n), 5000, 11000, 5.0, 5)) * _rise(n, 2.0)
    place(x, bell(0.08, 6270, partials=((1, 1.0), (2.76, 0.4)), tau=0.02), 0.0, 0.35)
    return filt(x, lo=2200)


def windup_lightning():
    # rising crackle: sparse ticks that thicken into a buzz while a thin hum climbs. Nothing low.
    d = 0.4
    n = n_(d)
    f = glide(180, 1300, d, 1.5)
    hum = np.sign(np.sin(ph(f))) * 0.25 + np.sin(ph(f * 2.01)) * 0.35
    x = filt(hum, lo=300, hi=6000) * _rise(n, 2.0) + zap(d, 18) * _rise(n, 2.4, 0.0) * 0.9
    x += 0.5 * crackle(d, 160, 9000, 19) * np.linspace(1, 0.4, n)
    return filt(x, lo=350, hi=11000)


def hit_dull():
    # the blade glances off a hard trunk: a dead low clank and a knock. No ring, no wet, no sparkle = "nothing happened".
    d = 0.26
    clank = bell(d, 232, partials=((1, 1.0), (1.62, 0.8), (2.37, 0.6), (3.56, 0.3)), tau=0.045, inharm=0.02)
    x = clank + 0.8 * thump(d, 150, 80, 0.04, 0.5) + 0.35 * bp(white(n_(d)), 1500, 2) * env(d, 0.0005, 0.012)
    return filt(drive(pk(x), 1.5), lo=90, hi=2600)


def interrupt():
    # "you broke its attack": a hard bone crack, then a pained shriek that is choked off, over a falling two-note stab.
    d = 0.95
    out = np.zeros(n_(d))
    place(out, filt(white(n_(0.05)), lo=1400) * env(0.05, 0.0003, 0.008), 0.0, 1.3)
    place(out, crackle(0.2, 520, 6500, 24) * env(0.2, 0.001, 0.05), 0.0, 0.9)
    place(out, thump(0.4, 190, 48, 0.1, 0.4), 0.0, 1.1)
    shriek = roar(0.6, 420, 170, rough=0.45, bright=1.7, formants=((820, 4), (1750, 4), (3300, 3)), breath=0.5) * env(0.6, 0.012, 0.16, 0.08)
    place(out, shriek, 0.05, 0.8)
    for at, f in ((0.02, 1568.0), (0.13, 1046.5)):
        place(out, bell(0.4, f, partials=((1, 1.0), (2.0, 0.4), (3.01, 0.2)), tau=0.12), at, 0.4)
    place(out, squelch(0.3, 60, 250, 1500, 25) * env(0.3, 0.02, 0.1), 0.45, 0.3)
    return reverb(drive(pk(out), 2.0), 0.6, 0.18, 5000)


def body_walk():
    # a full step of the whole body (it walks, not just turns): lower and longer than body_step, with the floor answering.
    d = 0.75
    x = thump(d, 64, 20, 0.24, 0.12) * 1.4 + 0.5 * filt(white(n_(d)), lo=45, hi=340) * env(d, 0.004, 0.1)
    x += 0.25 * crackle(d, 55, 2000, 26) * env(d, 0.05, 0.22)
    place(x, thump(0.3, 48, 24, 0.12, 0.0), 0.11, 0.5)
    return reverb(drive(pk(x), 2.0), 0.7, 0.18, 1200)


def hit_confirm():
    # the "it landed" tick for the local player: 90 ms, bright, a hard transient with a two-note chirp and a little knock.
    d = 0.09
    t = tt(d)
    click = filt(white(len(t)), lo=2500) * env(d, 0.0003, 0.004)
    chirp = (np.sin(TAU * 1760 * t) + 0.7 * np.sin(TAU * 2640 * t) + 0.3 * np.sin(TAU * 5280 * t)) * env(d, 0.0008, 0.016)
    knock = np.sin(ph(glide(420, 180, d))) * env(d, 0.0008, 0.012)
    return click * 0.9 + chirp * 0.8 + knock * 0.7


def hit_heavy():
    # a big clean hit on an exposed / nearly cut neck: deep punch, a crack, a short bright ring on top.
    d = 0.34
    n = n_(d)
    x = thump(d, 150, 38, 0.11, 0.9) * 1.3
    x += 0.8 * crackle(d, 420, 5000, 13) * env(d, 0.001, 0.035)
    x += 0.5 * squelch(d, 120, 300, 2200, 14) * env(d, 0.002, 0.06)
    x += 0.4 * bell(d, 1980, partials=((1, 1.0), (1.5, 0.7), (2.52, 0.4)), tau=0.07)
    x += 0.6 * filt(white(n), lo=1800) * env(d, 0.0004, 0.006)
    return drive(pk(x), 2.6)


def bite_windup():
    # a head rears back: a rising throat growl with a sharp hiss on top (the tell of the bite).
    d = 0.95
    n = n_(d)
    g = roar(d, 70, 118, rough=0.9, bright=0.8, formants=((380, 5), (900, 5), (2100, 4)), breath=0.3)
    hiss = sweepfilt(white(n), 3200, 6800, 2.0, 6) * (0.75 + 0.25 * lfo_noise(n, 30))
    up = np.linspace(0.12, 1, n) ** 1.6
    return fade(pk(g * up * 0.9 + pk(hiss) * up * 0.75), 0.04, 0.05)


def bite_snap():
    # the jaws slam shut: hard bone clack (double), a punch of air and a short snarl.
    d = 0.5
    x = np.zeros(n_(d))
    for at, g, f in ((0.0, 1.0, 820), (0.028, 0.6, 1180)):
        k = (np.sin(ph(glide(f, f * 0.55, 0.09))) + 0.5 * np.sin(ph(glide(f * 2.4, f * 1.6, 0.09)))) * env(0.09, 0.0005, 0.016)
        k += filt(white(n_(0.09)), lo=2200) * env(0.09, 0.0003, 0.005)
        place(x, k, at, g)
    place(x, thump(0.35, 170, 45, 0.1, 0.3), 0.0, 1.1)
    place(x, roar(0.4, 190, 110, rough=0.7, bright=1.3, breath=0.4) * env(0.4, 0.01, 0.12), 0.05, 0.45)
    return reverb(drive(pk(x), 2.2), 0.4, 0.14, 5000, tail=False)


def tail_windup():
    # the tail drags and coils: low grinding scrape and a slowly rising rumble.
    d = 0.9
    n = n_(d)
    scrape = filt(white(n), lo=120, hi=900) * (0.5 + 0.5 * lfo_noise(n, 22)) ** 2
    rumble = np.sin(ph(glide(42, 78, d))) * (0.7 + 0.3 * lfo_noise(n, 9))
    grit = crackle(d, 90, 2600, 15) * 0.5
    up = np.linspace(0.2, 1, n) ** 1.4
    return fade(pk((pk(scrape) * 0.8 + rumble * 0.9 + grit) * up), 0.05, 0.06)


def tail_whoosh():
    # a tree trunk swung through the air: big low whoosh that swells and dies, with a slap of wind in the middle.
    d = 0.75
    n = n_(d)
    t = np.linspace(0, 1, n)
    x = sweepfilt(white(n), 140, 900, 1.3, 10, 0.6) * np.where(t < 0.45, (t / 0.45) ** 2, ((1 - t) / 0.55) ** 1.4)
    low = filt(white(n), lo=35, hi=200) * np.where(t < 0.5, t / 0.5, (1 - t) / 0.5) ** 1.5
    x = pk(x) + pk(low) * 0.9 + 0.35 * whoosh(d, 900, 2600, 2.0, 0.45)
    place(x, thump(0.3, 120, 40, 0.1, 0.1), 0.34, 0.6)
    return drive(pk(x), 1.8)


def body_step():
    # one foot of a house-sized animal: sub thud, stone grit, short room.
    d = 0.55
    x = thump(d, 82, 27, 0.17, 0.2) * 1.3 + 0.45 * filt(white(n_(d)), lo=70, hi=520) * env(d, 0.003, 0.07)
    x += 0.3 * crackle(d, 70, 2800, 16) * env(d, 0.03, 0.16)
    return reverb(drive(pk(x), 1.9), 0.5, 0.14, 1800)


def neck_hit():
    d = 0.28
    x = 0.6 * thump(d, 170, 60, 0.07, 0.5) + 1.1 * squelch(d, 110, 400, 2600, 11) * env(d, 0.002, 0.07) + 0.35 * bp(white(n_(d)), 2600, 3) * env(d, 0.001, 0.02)
    return drive(pk(x), 1.8)


def head_hit():
    d = 0.24
    knock = np.sin(ph(glide(520, 300, d))) * env(d, 0.001, 0.035) + 0.6 * np.sin(ph(glide(1270, 900, d))) * env(d, 0.001, 0.02)
    x = knock + 0.6 * thump(d, 140, 70, 0.05, 0.6) + 0.3 * bp(white(n_(d)), 3400, 2) * env(d, 0.001, 0.015)
    return drive(pk(x), 1.6)


def sever():
    d = 1.5
    out = np.zeros(n_(d))
    # the blade bites: bright metallic shing
    place(out, whoosh(0.16, 2500, 9000, 3, 0.15) + 0.6 * bell(0.16, 3100, tau=0.06, inharm=0.04), 0.0, 0.8)
    # the wet crunch of the neck parting
    cr = squelch(0.5, 150, 200, 3200, 21) * env(0.5, 0.004, 0.16)
    bone = crackle(0.22, 380, 4500, 22) * env(0.22, 0.002, 0.07)
    place(out, drive(pk(cr), 2.4), 0.04, 1.0)
    place(out, bone, 0.05, 0.7)
    place(out, thump(0.6, 130, 34, 0.2, 0.2), 0.05, 1.1)
    # a cut-off shriek of the head, falling in pitch
    shriek = roar(0.95, 250, 105, rough=0.55, bright=1.5, formants=((700, 4), (1500, 4), (3000, 3)), breath=0.5) * env(0.95, 0.03, 0.3, 0.12)
    place(out, shriek, 0.12, 0.6)
    place(out, squelch(0.8, 45, 200, 1400, 23) * env(0.8, 0.05, 0.3), 0.5, 0.35)
    # Phase 28, the strongest hit in the game: a hard cut transient, a longer steel ring and a sub drop under it
    place(out, filt(white(n_(0.05)), lo=1300) * env(0.05, 0.0003, 0.007), 0.0, 1.4)
    place(out, bell(0.5, 2350, partials=((1, 1.0), (1.47, 0.6), (2.09, 0.45), (2.83, 0.3)), tau=0.16, inharm=0.004), 0.0, 0.45)
    place(out, thump(1.0, 150, 24, 0.32, 0.2), 0.03, 1.5)
    place(out, filt(white(n_(0.5)), lo=50, hi=380) * env(0.5, 0.003, 0.12), 0.04, 0.7)
    return reverb(pk(out), 1.0, 0.18)


def head_thud():
    d = 0.8
    x = thump(d, 95, 30, 0.22, 0.25) * 1.2 + 0.5 * filt(white(n_(d)), lo=80, hi=700) * env(d, 0.002, 0.09)
    x += 0.3 * squelch(d, 50, 200, 1200, 31) * env(d, 0.01, 0.12)
    deb = crackle(d, 60, 3500, 32) * env(d, 0.05, 0.25) * 0.35
    return reverb(drive(pk(x + deb), 2.0), 0.7, 0.15)


def stump_writhe():
    d = 1.3
    x = squelch(d, 55, 180, 1600, 41) * (0.55 + 0.45 * np.sin(TAU * 3.1 * tt(d))) + 0.5 * roar(d, 60, 52, rough=0.9, bright=0.4, breath=0.2) * 0.6
    return fade(pk(x), 0.05, 0.25)


def regen_warn():
    d = 1.1
    t = tt(d)
    f = glide(196, 330, d)
    tone = (np.sin(ph(f)) + 0.6 * np.sin(ph(f * 1.498)) + 0.4 * np.sin(ph(f * 2.03))) * (0.5 + 0.5 * np.sin(TAU * 7 * t * (1 + t)) ** 2)
    x = tone * np.minimum(1, t / 0.05) * np.minimum(1, (d - t) / 0.15) + 0.25 * squelch(d, 40, 300, 1500, 51)
    return reverb(pk(x), 0.8, 0.3)


def split_grow():
    d = 1.9
    n = n_(d)
    t = tt(d)
    out = np.zeros(n)
    # eerie cluster rising: two voices drifting apart = one becoming two
    f = glide(110, 392, d, 1.4)
    for det, a in ((1.0, 1.0), (1.0 + 0.0, 0.0), (2 ** (1 / 12), 0.7), (1.5, 0.5), (2.0, 0.35)):
        spread = 1 + (det - 1) * np.linspace(0, 1, n) ** 0.7
        out += a * np.sin(ph(f * spread) + 2.5 * np.sin(TAU * 5.5 * t))
    out *= np.linspace(0.15, 1, n) ** 1.5
    # tearing / stretching flesh under it
    tear = squelch(d, 110, 250, 3000, 61) * np.linspace(0.2, 1, n)
    stretch = sweepfilt(white(n), 200, 2400, 5, 10) * (0.5 + 0.5 * lfo_noise(n, 30)) * np.linspace(0, 1, n)
    out = pk(out) * 0.8 + tear * 0.7 + pk(stretch) * 0.5
    # the fork snaps open at the end
    place(out, thump(0.3, 200, 60, 0.08, 0.8) + crackle(0.3, 500, 6000, 62) * env(0.3, 0.001, 0.06), d - 0.32, 1.0)
    return reverb(fade(pk(out), 0.05, 0.03), 1.2, 0.28)


def split_roar():
    # Phase 36: two younger, higher throats answering each other, still with a chest under them
    d = 1.75
    a = beast(d, 138, 78, swell(d, 0.07, 0.55, 0.42), ((470, 640, 4, 1.0), (1100, 860, 4, 0.6), (2500, 1700, 3, 0.3)), (27, 38), 0.9, seed=11)
    b = beast(d - 0.15, 187, 104, swell(d - 0.15, 0.07, 0.5, 0.4), ((600, 820, 4, 1.0), (1400, 1050, 4, 0.6), (2900, 2000, 3, 0.35)), (30, 40), 1.0, bright=4.0, seed=12)
    c = beast(d, 64, 42, swell(d, 0.04, 0.7, 0.4), ((260, 360, 3, 0.7),), (24, 30), 0.5, seed=13)
    out = np.zeros(n_(d))
    place(out, a, 0, 0.9)
    place(out, b, 0.15, 0.7)
    place(out, c, 0, 0.6)
    return fade(reverb(early(pk(out)), 1.32, 0.3), 0.004, 0.6)


def seal():
    d = 2.2
    out = np.zeros(n_(d))
    # deep bell of a ward closing
    place(out, bell(d, 73.4, tau=1.6) * 1.2 + bell(d, 146.8, tau=1.2) * 0.8 + bell(d, 220.2, tau=0.8, inharm=0.01) * 0.5, 0.0)
    # the element burns the wound shut: sizzle falling away
    siz = sweepfilt(white(n_(1.1)), 7000, 1800, 2.5, 8) * env(1.1, 0.004, 0.3)
    place(out, siz, 0.0, 0.55)
    # heavy stone-door slam
    place(out, thump(0.7, 150, 30, 0.25, 0.9), 0.0, 1.3)
    place(out, crackle(0.4, 300, 5000, 71) * env(0.4, 0.002, 0.1), 0.0, 0.5)
    # a high clean overtone = "it is done"
    place(out, bell(1.6, 587.3, partials=((1, 1.0), (2, 0.4), (3.01, 0.2)), tau=0.9), 0.06, 0.42)
    place(out, bell(1.6, 880.0, partials=((1, 1.0), (2, 0.35), (3.01, 0.15)), tau=0.8), 0.1, 0.26)
    # Phase 28: the curse snaps (a brittle crack of glassy shards) ...
    place(out, filt(white(n_(0.04)), lo=1800) * env(0.04, 0.0003, 0.006), 0.0, 1.0)
    for i, f in enumerate((3136.0, 4186.0, 5588.0)):
        place(out, bell(0.3, f, partials=((1, 1.0), (2.4, 0.4)), tau=0.06, inharm=0.01), 0.01 + 0.03 * i, 0.3)
    # ... and the element light is extinguished: a tone that falls and dies with a last breath of steam
    place(out, np.sin(ph(glide(880, 110, 0.9, 0.7))) * env(0.9, 0.02, 0.22, 0.1), 0.18, 0.3)
    place(out, sweepfilt(white(n_(0.9)), 5000, 600, 2.0, 8) * env(0.9, 0.05, 0.25, 0.1), 0.25, 0.35)
    return reverb(pk(out), 2.0, 0.35, 3000)


def resist():
    d = 0.6
    t = tt(d)
    clank = (np.sin(TAU * 185 * t) + 0.8 * np.sin(TAU * 277 * t) + 0.5 * np.sin(TAU * 196 * t)) * env(d, 0.002, 0.12)
    suck = sweepfilt(white(n_(d)), 2500, 300, 3, 8) * np.linspace(0.2, 1, n_(d)) ** 2 * env(d, 0.01, 0.3, 0.2) * 0.6
    x = clank + suck + 0.5 * thump(d, 120, 70, 0.05, 0.2)
    return fade(drive(pk(x), 1.5), 0.002, 0.08)


def orb_spawn():
    d = 1.0
    t = tt(d)
    x = shimmer(d, 440, (1, 1.5, 2, 3, 4)) * np.minimum(1, t / 0.25) * np.exp(-np.maximum(0, t - 0.3) / 0.3)
    for i, f in enumerate((660, 880, 1320)):
        place(x, bell(0.6, f, partials=((1, 1.0), (2.0, 0.3), (3.0, 0.15)), tau=0.25), 0.08 + i * 0.09, 0.5)
    return reverb(pk(x), 0.9, 0.3, 6000)


def absorb_loop():
    # exactly loopable: every component has an integer number of cycles in 1 s
    d = 1.0
    t = tt(d)
    x = np.zeros(len(t))
    for i, f in enumerate((220, 330, 440, 660, 990)):
        x += np.sin(TAU * f * t) * (0.55 + 0.45 * np.sin(TAU * (6 + 2 * i) * t + i)) / (1 + 0.4 * i)
    air = filt(white(len(t)), lo=2500, hi=9000) * (0.5 + 0.5 * np.sin(TAU * 8 * t)) * 0.25
    air = air * np.minimum(1, t / 0.05) * np.minimum(1, (d - t) / 0.05)
    return pk(x) * 0.8 + air


def absorb_done():
    d = 0.9
    x = np.zeros(n_(d))
    for i, f in enumerate((440, 554.4, 659.3, 880, 1318.5)):
        place(x, bell(d, f, partials=((1, 1.0), (2, 0.35), (3, 0.15)), tau=0.35), i * 0.025, 0.8 / (1 + 0.2 * i))
    place(x, whoosh(0.25, 800, 5000, 2, 0.8), 0.0, 0.5)
    return reverb(pk(x), 0.8, 0.25, 6000)


def deny():
    d = 0.34
    t = tt(d)
    gate = ((t < 0.12) | ((t > 0.17) & (t < 0.3))).astype(float)
    x = (np.sin(TAU * 110 * t) + 0.6 * np.sin(TAU * 116.5 * t) + 0.3 * saw(TAU * 55 * t)) * gate
    return fade(filt(x, hi=1400), 0.004, 0.03)


def fire_breath():
    d = 2.2
    n = n_(d)
    x = filt(white(n), lo=70, hi=900) * (0.7 + 0.3 * lfo_noise(n, 14)) * 1.2 + sweepfilt(white(n), 900, 2600, 1.5, 6) * 0.6 * (0.6 + 0.4 * lfo_noise(n, 22))
    x += 0.35 * crackle(d, 160, 5000, 81)
    return fade(drive(pk(x), 2.2), 0.18, 0.5)


def fire_bomb():
    d = 0.7
    x = whoosh(d, 200, 900, 1.5, 0.15) + 0.9 * thump(d, 160, 60, 0.12, 0.2) + 0.3 * crackle(d, 150, 4000, 82) * env(d, 0.02, 0.3)
    return drive(pk(x), 1.8)


def fire_explode():
    d = 1.2
    n = n_(d)
    x = thump(d, 120, 28, 0.3, 0.6) * 1.3 + filt(white(n), lo=60, hi=1800) * env(d, 0.002, 0.22) + 0.4 * crackle(d, 220, 6000, 83) * env(d, 0.03, 0.4)
    return reverb(drive(pk(x), 2.6), 0.9, 0.2)


def ice_breath():
    d = 2.2
    n = n_(d)
    x = sweepfilt(white(n), 2500, 6500, 1.8, 6) * (0.75 + 0.25 * lfo_noise(n, 12)) + 0.3 * filt(white(n), lo=7000)
    tink = np.zeros(n)
    for i in range(26):
        f = rng.uniform(2500, 7000)
        place(tink, bell(0.2, f, partials=((1, 1.0), (2.7, 0.3)), tau=0.05), rng.uniform(0.1, d - 0.3), rng.uniform(0.2, 0.6))
    return fade(pk(pk(x) + 0.5 * tink), 0.2, 0.5)


def ice_shard():
    d = 0.4
    x = whoosh(0.22, 3000, 10000, 3, 0.1) + 0.7 * np.concatenate([bell(0.22, 4200, tau=0.05, inharm=0.05), np.zeros(0)])
    y = np.zeros(n_(d))
    place(y, x, 0)
    return reverb(pk(y), 0.3, 0.2, 9000, tail=False)


def ice_shatter():
    d = 0.9
    x = np.zeros(n_(d))
    place(x, filt(white(n_(0.12)), lo=2500) * env(0.12, 0.001, 0.03), 0, 0.9)
    for i in range(32):
        f = rng.uniform(1800, 9000)
        place(x, bell(0.3, f, partials=((1, 1.0), (2.4, 0.4), (4.1, 0.2)), tau=rng.uniform(0.03, 0.12)), rng.exponential(0.12), rng.uniform(0.2, 0.8))
    place(x, thump(0.3, 220, 90, 0.05, 0.3), 0, 0.5)
    return reverb(pk(x), 0.6, 0.2, 9000)


def bolt_charge():
    d = 1.1
    n = n_(d)
    t = tt(d)
    f = glide(120, 900, d, 1.6)
    hum = np.sign(np.sin(ph(f))) * 0.3 + np.sin(ph(f * 2.01)) * 0.4
    x = filt(hum, lo=200, hi=5000) * np.linspace(0.1, 1, n) ** 2 + zap(d, 91) * np.linspace(0, 1, n) ** 2 * 0.8
    return fade(pk(x), 0.03, 0.02)


def bolt_fire():
    d = 0.55
    n = n_(d)
    crack = filt(white(n), lo=1200) * env(d, 0.0005, 0.03) * 1.3
    x = crack + zap(d, 92) * env(d, 0.001, 0.12) + 0.8 * thump(d, 200, 50, 0.1, 0)
    return reverb(drive(pk(x), 2.0), 0.6, 0.2, 8000)


def sky_warn():
    d = 1.0
    n = n_(d)
    x = filt(white(n), lo=40, hi=300) * (0.5 + 0.5 * lfo_noise(n, 16)) * np.linspace(0.3, 1, n) + zap(d, 93) * np.linspace(0, 0.7, n) ** 2 * 0.5
    x += 0.3 * np.sin(ph(glide(600, 1500, d, 2))) * np.linspace(0, 1, n) ** 2
    return fade(pk(x), 0.05, 0.05)


def sky_strike():
    d = 1.3
    n = n_(d)
    crack = filt(white(n), lo=900) * env(d, 0.0005, 0.045) * 1.4
    rumble = filt(white(n), lo=30, hi=260) * env(d, 0.01, 0.45) * (0.6 + 0.4 * lfo_noise(n, 12)) * 1.5
    x = crack + rumble + thump(d, 100, 30, 0.25, 0) + 0.6 * zap(d, 94) * env(d, 0.001, 0.08)
    return reverb(drive(pk(x), 2.4), 1.2, 0.25)


def hydra_roar():
    # Phase 36: three irregular throats (beast), a chest blow at the opening, pitch fall, long dark tail. 4.2 s as before.
    d = 2.6
    a = beast(d, 92, 46, swell(d, 0.16, 0.95, 0.5), ((330, 520, 4, 0.9), (780, 620, 4, 0.5), (1900, 1300, 3, 0.22)), (25, 36), 0.8, seed=1)
    b = beast(d, 141, 72, swell(d, 0.3, 0.75, 0.42), ((480, 640, 4, 0.9), (1150, 820, 4, 0.5), (2500, 1700, 3, 0.25)), (29, 40), 1.0, bright=4.0, seed=2)
    c = beast(d, 58, 37, swell(d, 0.08, 1.15, 0.6), ((220, 320, 3, 0.7), (560, 430, 4, 0.3)), (24, 31), 0.5, sub=1.1, seed=3)
    x = 0.95 * a + 0.7 * b + 0.5 * c
    place(x, thump(0.8, 84, 34, 0.25, 0.1), 0.1, 0.3)
    return fade(reverb(early(drive(pk(x), 1.5)), 1.47, 0.3, 2600), 0.004, 0.6)


def hydra_hurt():
    # Phase 36: pain of something huge: a hoarse yelp that breaks downwards, with a chest
    d = 0.95
    x = beast(d, 205, 88, swell(d, 0.02, 0.14, 0.24), ((620, 480, 4, 1.0), (1450, 980, 4, 0.6), (2900, 1900, 3, 0.35)), (28, 40), 1.3, jitter=0.16, bright=4.5, seed=51)
    c = beast(d, 84, 50, swell(d, 0.02, 0.2, 0.28), ((260, 300, 3, 0.7),), (25, 34), 0.5, seed=52)
    return fade(reverb(early(pk(0.9 * x + 0.6 * c)), 0.62, 0.22), 0.004, 0.6)


def danger():
    d = 1.8
    out = np.zeros(n_(d))
    # two war-drum hits and a low horn swell
    for at in (0.0, 0.28):
        place(out, thump(0.6, 120, 42, 0.2, 0.35), at, 1.1)
    t = tt(1.5)
    horn = (saw(TAU * 73.4 * t) + 0.7 * saw(TAU * 110.0 * t + 1) + 0.4 * saw(TAU * 147.2 * t)) * np.minimum(1, t / 0.4) * np.minimum(1, (1.5 - t) / 0.5)
    place(out, filt(horn, hi=700 + 0, lo=50), 0.25, 0.45)
    return reverb(pk(out), 1.2, 0.3)


def overload():
    d = 3.0
    n = n_(d)
    out = np.zeros(n)
    for i, (f0, f1) in enumerate(((90, 60), (140, 95), (190, 120), (240, 150))):
        dd = d - 0.2 * i
        place(out, roar(dd, f0, f1, rough=0.7, bright=1.2) * env(dd, 0.15, 0.9, 1.0), 0.2 * i, 1.0 / (1 + 0.25 * i))
    rise = np.sin(ph(glide(80, 640, d, 1.7))) * np.linspace(0, 1, n) ** 2 * 0.5
    out = pk(out) + rise + filt(white(n), lo=40, hi=400) * np.linspace(0, 1, n) ** 2 * 0.6
    at, gap, g = 0.0, 0.46, 0.55
    while at < d - 1.0:
        place(out, thump(0.35, 105, 40, 0.1, 0.15), at, g)
        at += gap
        gap = max(0.09, gap * 0.84)
        g = min(1.2, g * 1.08)
    place(out, thump(0.9, 130, 26, 0.35, 0.5), d - 0.95, 1.5)
    return reverb(drive(pk(out), 2.2), 2.0, 0.3)


def lubdub(gap=0.24, f=62):
    out = np.zeros(n_(0.8))
    place(out, thump(0.3, f * 1.5, f * 0.6, 0.07, 0.05), 0.0, 1.0)
    place(out, thump(0.3, f * 1.8, f * 0.75, 0.05, 0.05), gap, 0.75)
    return filt(out, hi=500)


def heart_beat():
    return pk(lubdub())


def heart_expose():
    d = 2.6
    out = np.zeros(n_(d))
    place(out, thump(1.0, 100, 24, 0.4, 0.4), 0.0, 1.3)
    place(out, sweepfilt(white(n_(1.2)), 300, 3000, 2, 8) * env(1.2, 0.3, 0.3) * 0.5, 0.0)
    place(out, bell(2.2, 98, tau=1.4) + 0.5 * bell(2.2, 146.8, tau=1.0), 0.15, 0.7)
    place(out, lubdub(), 0.9, 1.2)
    place(out, lubdub(), 1.75, 1.2)
    return reverb(pk(out), 1.6, 0.3, 3500)


def heart_burst():
    d = 2.4
    out = np.zeros(n_(d))
    place(out, squelch(0.7, 170, 200, 3000, 101) * env(0.7, 0.003, 0.2), 0.0, 1.0)
    place(out, thump(1.2, 140, 24, 0.45, 0.7), 0.0, 1.5)
    place(out, filt(white(n_(0.05)), lo=1200) * env(0.05, 0.0003, 0.008), 0.0, 1.2)
    place(out, np.sin(ph(glide(70, 26, 1.4, 0.6))) * env(1.4, 0.004, 0.5), 0.02, 1.0)
    place(out, filt(white(n_(1.2)), lo=60, hi=2500) * env(1.2, 0.002, 0.3), 0.0, 0.7)
    place(out, roar(1.8, 200, 55, rough=0.6, bright=1.3) * env(1.8, 0.05, 0.6, 0.3), 0.15, 0.7)
    for i, f in enumerate((293.7, 440, 587.3, 880)):
        place(out, bell(1.8, f, partials=((1, 1.0), (2, 0.4), (3, 0.2)), tau=0.9), 0.5 + 0.08 * i, 0.3)
    return reverb(drive(pk(out), 1.8), 2.0, 0.32)


def player_hurt():
    d = 0.32
    x = thump(d, 190, 80, 0.06, 0.6) + 0.6 * bp(white(n_(d)), 900, 1.5) * env(d, 0.002, 0.05) + 0.3 * np.sin(ph(glide(420, 240, d))) * env(d, 0.005, 0.08)
    return drive(pk(x), 2.0)


def player_down():
    d = 1.4
    t = tt(d)
    x = (np.sin(ph(glide(220, 82, d))) + 0.5 * np.sin(ph(glide(330, 110, d)))) * env(d, 0.01, 0.5) + 0.8 * np.concatenate([thump(0.5, 150, 40, 0.15, 0.3), np.zeros(n_(d) - n_(0.5))])
    return reverb(pk(x), 1.0, 0.3)


def respawn():
    d = 1.1
    x = np.zeros(n_(d))
    for i, f in enumerate((220, 293.7, 440, 587.3)):
        place(x, bell(0.8, f, partials=((1, 1.0), (2, 0.35), (3, 0.12)), tau=0.4), i * 0.1, 0.7)
    place(x, whoosh(0.6, 400, 3000, 2, 0.85), 0.0, 0.35)
    return reverb(pk(x), 0.9, 0.3, 6000)


def ui_click():
    d = 0.14
    t = tt(d)
    x = (np.sin(TAU * 196 * t) + 0.6 * np.sin(TAU * 392 * t) + 0.3 * np.sin(TAU * 1175 * t)) * env(d, 0.001, 0.03) + 0.4 * bp(white(len(t)), 2200, 2) * env(d, 0.0005, 0.006)
    return fade(x, 0.0005, 0.02)


# ---------------------------------------------------------------------------
# music: D minor, 96 BPM, 8 bars of 4/4 = 20 s per loop. Tails wrap round to the start so the loop is seamless.
# ---------------------------------------------------------------------------
BPM = 96
BEAT = 60 / BPM
BARS = 8
LOOP = BARS * 4 * BEAT
D1, A1, D2, F2, G2, A2, Bb2, C3, D3, E3, F3, G3, A3, Bb3, C4, D4, F4, A4 = (
    36.71, 55.0, 73.42, 87.31, 98.0, 110.0, 116.54, 130.81, 146.83, 164.81, 174.61, 196.0, 220.0, 233.08, 261.63, 293.66, 349.23, 440.0)


def wrap(buf):
    n = n_(LOOP)
    out = buf[:n].copy()
    tail = buf[n:]
    k = 0
    while len(tail) > 0:
        m = min(n, len(tail))
        out[:m] += tail[:m]
        tail = tail[m:]
        k += 1
    return out


def pad_note(f, d, bright=900, vib=0.004):
    t = tt(d)
    x = np.zeros(len(t))
    for det in (0.994, 1.0, 1.007):
        x += saw(TAU * f * det * t + 2 * np.pi * rng.uniform() + vib * f * np.sin(TAU * 4.6 * t))
    x = filt(x, hi=bright, lo=40)
    a = min(0.6, d * 0.3)
    return x * np.minimum(1, t / a) * np.minimum(1, (d - t) / a)


def choir_note(f, d):
    t = tt(d)
    src = saw(TAU * f * t + 0.02 * f * np.sin(TAU * 5.2 * t)) + saw(TAU * f * 1.006 * t)
    x = bp(src, 650, 5) + 0.7 * bp(src, 1100, 6) + 0.3 * bp(src, 2500, 6)
    a = min(0.8, d * 0.35)
    return x * np.minimum(1, t / a) * np.minimum(1, (d - t) / a)


def taiko(f=58, gain=1.0):
    return (thump(0.7, f * 2.2, f * 0.7, 0.2, 0.25) + 0.25 * filt(white(n_(0.7)), lo=100, hi=900) * env(0.7, 0.001, 0.05)) * gain


def stab(f, d=0.35):
    t = tt(d)
    x = saw(TAU * f * t) + saw(TAU * f * 1.008 * t) + 0.5 * saw(TAU * f * 2 * t)
    return filt(x, hi=1800, lo=60) * env(d, 0.008, 0.12)


def low_string(f, d=0.2):
    t = tt(d)
    x = saw(TAU * f * t) + 0.6 * saw(TAU * f * 1.01 * t)
    return filt(x, hi=1100, lo=50) * env(d, 0.01, 0.09)


def music(level):
    n = n_(LOOP)
    L = np.zeros(n + n_(4.0))
    R = np.zeros(n + n_(4.0))

    def put(x, at, g=1.0, pan=0.0):
        place(L, x, at, g * (1 - 0.5 * max(0, pan)))
        place(R, x, at, g * (1 + 0.5 * min(0, pan)))

    bar = 4 * BEAT
    # harmony: Dm | Dm | Bb | Bb | Gm | Gm | A | A
    roots = [D2, D2, Bb2 / 2, Bb2 / 2, G2 / 2 * 1.0, G2 / 2, A1, A1]
    chords = [(D3, F3, A3), (D3, F3, A3), (D3, F3, Bb3), (D3, F3, Bb3), (D3, G3, Bb3), (D3, G3, Bb3), (C3 * 1.0595, E3, A3), (C3 * 1.0595, E3, A3)]
    # drone + low pad (all levels)
    for b in range(0, BARS, 2):
        put(pad_note(roots[b], 2 * bar + 0.6, 260), b * bar, 0.32 if level == 0 else 0.3)
        put(pad_note(D2, 2 * bar + 0.6, 200), b * bar, 0.15)
        g = (0.26, 0.26, 0.28)[level]
        for i, f in enumerate(chords[b]):
            put(pad_note(f, 2 * bar + 0.6, (600, 900, 1300)[level]), b * bar, g, pan=(-0.6, 0, 0.6)[i])
    if level == 0:
        # sparse: a heartbeat drum and a distant bell
        # Phase 28 lobby bed: the sealed temple at rest. A slow far drum (every second bar), bells answering each
        # other left and right, a held choir tone. No pulse that asks you to hurry.
        for b in range(0, BARS, 2):
            put(taiko(46, 0.4), b * bar)
        for b, f, pan in ((1, A3, 0.5), (3, D4, -0.5), (5, F3, 0.5), (7, A3, -0.5)):
            put(bell(3.4, f, tau=1.9), b * bar + 2 * BEAT, 0.24, pan=pan)
        put(choir_note(A3, 2 * bar), 2 * bar, 0.2, pan=-0.3)
        put(choir_note(D3, 2 * bar), 6 * bar, 0.24, pan=0.3)
    if level >= 1:
        # ostinato in the low strings (eighths), drums on 1 and 3 with pickups
        pat = [0, 0, 2, 0, 1, 0, 2, 1]
        for b in range(BARS):
            tones = [roots[b] * 2, chords[b][1], chords[b][2]]
            for i in range(8):
                put(low_string(tones[pat[i]] * (1 if level == 1 else 1), BEAT * 0.45), b * bar + i * BEAT / 2, 0.22 if i % 2 else 0.3, pan=-0.3)
            put(taiko(55, 0.9), b * bar)
            put(taiko(62, 0.6), b * bar + 2 * BEAT)
            put(taiko(70, 0.4), b * bar + 3.5 * BEAT)
        for b in (2, 6):
            put(choir_note(chords[b][2], 2 * bar), b * bar, 0.14, pan=0.3)
        # Phase 28: a temple and a colossal beast - a great gong on bars 1 and 5, a low monks' drone on the roots,
        # and a deep second drum that makes every down-beat a footfall
        for b in (0, 4):
            put(bell(5.0, D2, partials=((1, 1.0), (1.48, 0.7), (2.01, 0.6), (2.74, 0.4), (3.76, 0.25), (5.1, 0.12)), tau=2.6, inharm=0.006), b * bar, 0.2)
        for b in range(0, BARS, 2):
            put(choir_note(roots[b] * 2, 2 * bar + 0.4), b * bar, 0.16, pan=-0.3)
        for b in range(BARS):
            put(taiko(38, 0.7), b * bar)
    if level >= 2:
        # driving sixteenth pulse, brass stabs, high choir line, extra drums
        for b in range(BARS):
            for i in range(16):
                acc = 0.3 if i % 4 == 0 else 0.16
                put(low_string(roots[b] * 2, BEAT * 0.22), b * bar + i * BEAT / 4, acc, pan=0.3)
            for at in (1.0, 1.5, 2.75, 3.0, 3.25, 3.75):
                put(taiko(78, 0.42), b * bar + at * BEAT, pan=0.2)
            for at in (0, 1.5, 3):
                for f in chords[b]:
                    put(stab(f * 2), b * bar + at * BEAT, 0.11)
            hi = filt(white(n_(0.08)), lo=6000) * env(0.08, 0.001, 0.015)
            for i in range(8):
                put(hi, b * bar + (i + 0.5) * BEAT / 2, 0.1, pan=-0.4)
        mel = [(0, D4, 2), (2, F4, 2), (4, D4, 2), (6, Bb3 * 2 / 2, 2), (8, G3 * 2, 2), (10, Bb3, 2), (12, A3 * 2 / 2, 2), (14, C4 * 1.0595, 2)]
        for hb, f, ln in mel:
            put(choir_note(f, ln * 2 * BEAT + 0.3), hb * 2 * BEAT, 0.2)
    st = np.stack([wrap(L), wrap(R)], axis=1)
    m = np.max(np.abs(st))
    st = np.tanh(st / m * 1.5) / np.tanh(1.5)
    return st * 0.9


def music_low():
    return music(0)


def music_mid():
    return music(1)


def music_high():
    return music(2)


def victory():
    d = 6.5
    out = np.zeros(n_(d))
    place(out, thump(1.0, 110, 30, 0.35, 0.3), 0, 0.9)
    # D major: the curse lifts
    prog = [(0.0, (D3, 185.0, A3)), (1.4, (G3, 246.9, D4)), (2.8, (A3, 277.2, 329.6)), (4.0, (D3, 185.0, A3, D4, 369.99))]
    for at, ch in prog:
        ln = 2.4 if at >= 4.0 else 1.7
        for f in ch:
            place(out, pad_note(f, ln, 1500), at, 0.25)
            place(out, choir_note(f * 2, ln), at, 0.12)
    for i, f in enumerate((587.3, 740, 880, 1174.7)):
        place(out, bell(2.2, f, partials=((1, 1.0), (2, 0.4), (3, 0.2)), tau=1.0), 4.0 + 0.12 * i, 0.22)
    place(out, taiko(55, 0.8), 4.0)
    # Phase 28 theme: A - D - F# | G - B | A - C# - E | D (the tonic, held)
    for at, f, ln in ((0.0, 440.0, 0.5), (0.45, 587.33, 0.5), (0.9, 739.99, 0.65), (1.4, 783.99, 0.75), (2.1, 987.77, 0.8),
                      (2.8, 880.0, 0.45), (3.2, 1108.73, 0.45), (3.6, 1318.5, 0.5), (4.0, 1174.66, 2.3)):
        t = tt(ln)
        horn = filt(saw(TAU * f / 2 * t) + 0.6 * saw(TAU * f / 2 * 1.004 * t), lo=120, hi=1500) * np.minimum(1, t / 0.05) * np.minimum(1, (ln - t) / 0.18)
        place(out, horn, at, 0.2)
        place(out, bell(min(1.6, ln + 0.6), f, partials=((1, 1.0), (2, 0.3), (3, 0.1)), tau=0.5), at, 0.13)
    return reverb(pk(out), 2.2, 0.3)


def defeat():
    d = 4.8
    out = np.zeros(n_(d))
    place(out, taiko(45, 1.2), 0)
    for at, ch in ((0.0, (D3, F3, A3)), (1.5, (C3 * 1.0595, E3, 207.65)), (3.0, (D2, A2, D3, F3))):
        for f in ch:
            place(out, pad_note(f, 1.9 if at < 3 else 1.75, 700), at, 0.3)
    place(out, roar(2.5, 80, 48, rough=0.85, bright=0.6) * env(2.5, 0.3, 0.8, 0.6), 1.8, 0.35)
    place(out, taiko(40, 1.0), 3.0)
    return reverb(pk(out), 1.8, 0.3, 2500)


# ---------------------------------------------------------------------------
# Phase 28 additions
# ---------------------------------------------------------------------------
def roar_fire():
    # low and heavy: a furnace with a throat. Two deep voices, slow growl, crackle; nothing above ~3.5 kHz.
    d = 2.3
    n = n_(d)
    a = roar(d, 78, 50, rough=0.9, bright=1.0, formants=((300, 5), (700, 5), (1500, 4)), breath=0.3) * env(d, 0.14, 0.7, 0.8)
    b = roar(d, 52, 39, rough=0.8, bright=0.3, breath=0.15) * env(d, 0.08, 0.9, 0.9) * 0.8
    furnace = filt(white(n), lo=60, hi=700) * (0.6 + 0.4 * lfo_noise(n, 14)) * env(d, 0.25, 0.6, 0.6) * 0.5
    x = pk(a + b) + furnace + 0.2 * crackle(d, 160, 3500, 201) * env(d, 0.2, 0.7, 0.4)
    return reverb(filt(drive(pk(x), 2.4), hi=3600), 1.6, 0.28, 2500)


def roar_ice():
    # Phase 36: cold but heavy. A hoarse, mostly breath-driven throat with a real chest, hissing frozen air and cracking
    # ice on top (the glass ring is a garnish now, not the voice).
    d = 1.75
    n = n_(d)
    a = beast(d, 118, 66, swell(d, 0.05, 0.55, 0.45), ((620, 900, 4, 0.9), (1700, 1250, 4, 0.7), (3600, 2600, 3, 0.5)), (28, 40), 1.9, jitter=0.18, bright=6.0, seed=21)
    c = beast(d, 70, 44, swell(d, 0.05, 0.7, 0.45), ((260, 380, 3, 0.6),), (25, 33), 0.7, seed=22)
    hiss = pk(sweepfilt(white(n), 6800, 3000, 1.6, 8) * (0.6 + 0.4 * lfo_noise(n, 17))) * swell(d, 0.08, 0.35, 0.4)
    ice = crackle(d, 70, 7000, 221) * swell(d, 0.12, 0.4, 0.4)
    glass = np.zeros(n)
    for i, f in enumerate((2637.0, 4186.0, 5274.0)):
        place(glass, bell(1.2, f, partials=((1, 1.0), (2.76, 0.4), (5.4, 0.2)), tau=0.35, inharm=0.006), 0.02 + 0.07 * i, 0.5 / (1 + 0.4 * i))
    x = 0.8 * a + 0.4 * c + 0.6 * hiss + 0.55 * ice + 0.22 * pk(glass)
    return fade(reverb(early(drive(pk(x), 1.4)), 1.22, 0.28, 7000), 0.004, 0.6)


def roar_lightning():
    # Phase 36: a short, violent bark: rising throat torn by an electric stutter, a hard crack and a thunder belly.
    d = 1.05
    n = n_(d)
    a = beast(d, 104, 128, swell(d, 0.01, 0.34, 0.2), ((640, 960, 4, 1.0), (1600, 2100, 4, 0.7), (3200, 3600, 3, 0.4)), (32, 46), 1.2, jitter=0.22, bright=6.0, seed=31)
    c = beast(d, 62, 48, swell(d, 0.01, 0.4, 0.25), ((280, 340, 3, 0.7),), (25, 34), 0.6, seed=32)
    chop = 0.35 + 0.65 * (np.sin(ph(np.full(n, 23.0) * (1 + 0.6 * lfo_noise(n, 12)))) > -0.2)
    x = 0.95 * a * filt(chop, hi=300) + 0.4 * c + 0.8 * zap(d, 211)[:n] * env(d, 0.002, 0.25, 0.2)
    x += 0.2 * pk(filt(white(n), lo=40, hi=220) * (0.5 + 0.5 * lfo_noise(n, 20))) * swell(d, 0.02, 0.2, 0.3)
    place(x, filt(white(n_(0.04)), lo=1500) * env(0.04, 0.0003, 0.008), 0.0, 1.0)
    return fade(reverb(early(drive(pk(x), 1.8)), 0.52, 0.22, 7000), 0.004, 0.6)


def awaken():
    # 3.6 s (HYDRA.awakenSeconds): the sealed thing stirs. Deep stone rumble growing, slabs cracking loose, one long
    # rising breath, and a heavy settle at 2.5 s that leaves room for the three roars (2.4 - 3.3 s, played by fx.ts).
    d = 3.6
    n = n_(d)
    t = tt(d)
    up = np.linspace(0, 1, n)
    rumble = filt(white(n), lo=28, hi=150) * (0.6 + 0.4 * lfo_noise(n, 7)) * (0.25 + 0.75 * up ** 1.2)
    sub = np.sin(ph(glide(34, 52, d))) * (0.3 + 0.7 * up) * (0.75 + 0.25 * lfo_noise(n, 5))
    grind = filt(white(n), lo=180, hi=1100) * (0.5 + 0.5 * lfo_noise(n, 20)) ** 3 * (0.2 + 0.8 * up)
    out = pk(rumble) * 0.7 + sub * 0.5 + pk(grind) * 0.9
    for i, (at, g) in enumerate(((0.35, 0.5), (0.9, 0.6), (1.3, 0.5), (1.75, 0.8), (2.2, 0.7))):
        place(out, crackle(0.35, 260, 4200, 220 + i) * env(0.35, 0.002, 0.09) + 0.8 * thump(0.35, 120, 45, 0.09, 0.3), at, g)
    m = n_(1.6)
    breath = pk(sweepfilt(white(m), 350, 2400, 1.6, 8, 1.3)) * np.linspace(0, 1, m) ** 1.8
    place(out, fade(breath, 0.01, 0.12), 0.9, 1.0)
    growl = roar(1.7, 48, 82, rough=0.9, bright=0.5, breath=0.2) * np.linspace(0.05, 1, n_(1.7)) ** 1.6
    place(out, fade(growl, 0.02, 0.2), 0.85, 0.8)
    out *= np.where(t < 2.55, 1.0, np.exp(-(t - 2.55) / 0.45))
    place(out, thump(0.9, 90, 26, 0.3, 0.3), 2.5, 0.9)
    return reverb(drive(pk(out), 1.9), 1.6, 0.25, 2200)


def first_split():
    # the EXTRA layer of the first split of a session. fx.ts plays it together with split_grow (and split_roar plus the
    # children's roars when the split is done), so this holds only what makes the moment bigger: the floor answering,
    # a gong of the broken seal, a low two-voice rise that drifts apart, heavier tearing, and a snap at 1.9 s.
    d = 2.4
    n = n_(d)
    out = np.zeros(n)
    place(out, thump(0.9, 120, 26, 0.35, 0.5), 0.0, 0.9)
    place(out, bell(2.4, 55.0, partials=((1, 1.0), (1.48, 0.7), (2.01, 0.6), (2.74, 0.4), (3.76, 0.25)), tau=1.8, inharm=0.006), 0.0, 0.5)
    m = n_(1.95)
    f = glide(55, 196, 1.95, 1.4)
    rise = (np.sin(ph(f)) + 0.7 * np.sin(ph(f * (1 + 0.5 * np.linspace(0, 1, m) ** 0.7))) + 0.3 * saw(ph(f * 0.5))) * np.linspace(0.1, 1, m) ** 1.5
    place(out, fade(filt(rise, hi=1200), 0.02, 0.04), 0.0, 0.55)
    tear = squelch(1.95, 130, 200, 2600, 231) * np.linspace(0.15, 1, m)
    place(out, tear, 0.0, 0.6)
    place(out, thump(0.4, 220, 50, 0.1, 0.9) + crackle(0.4, 520, 6000, 232) * env(0.4, 0.001, 0.07), 1.9, 1.1)
    return reverb(pk(out), 1.6, 0.3)


def release():
    # the curse lifting: a warm D major swell that opens upwards with air, and a few high bells. No impact, no roar.
    d = 4.2
    n = n_(d)
    t = tt(d)
    out = np.zeros(n)
    for f, g in ((D2, 0.5), (A2, 0.4), (D3, 0.4), (185.0, 0.3), (A3, 0.3), (D4, 0.2), (369.99, 0.15)):
        place(out, pad_note(f, d, 1600), 0.0, g)
    out *= np.minimum(1, t / 2.2) ** 1.5 * np.minimum(1, (d - t) / 1.2)
    air = pk(sweepfilt(white(n), 500, 6000, 1.5, 8, 0.8)) * np.sin(np.pi * np.linspace(0, 1, n)) ** 2
    out = pk(out) + 0.35 * air
    for i, f in enumerate((587.33, 880.0, 1174.66, 1479.98)):
        place(out, bell(2.0, f, partials=((1, 1.0), (2, 0.35), (3, 0.12)), tau=0.9), 1.6 + 0.22 * i, 0.18)
    return reverb(pk(out), 2.4, 0.35, 5000)


def music_danger():
    # danger-2 layer, played ON TOP of the battle loop by src/world/audioDirector.ts. 4 bars at the same 96 BPM (10 s).
    # Unpitched on purpose (it is not synchronised with the bed): a heartbeat on 1 and 3, a deep hit on every
    # down-beat, a dry bone rattle off the beat, a rising drum roll through the last bar.
    bars = 4
    bar = 4 * BEAT
    n = n_(bars * bar)
    L = np.zeros(n + n_(2.0))
    R = np.zeros(n + n_(2.0))

    def put(x, at, g=1.0, pan=0.0):
        place(L, x, at, g * (1 - 0.5 * max(0, pan)))
        place(R, x, at, g * (1 + 0.5 * min(0, pan)))

    hb = lubdub(0.22, 78) + 0.35 * np.concatenate([filt(white(n_(0.05)), lo=500, hi=2500) * env(0.05, 0.001, 0.01), np.zeros(n_(0.8) - n_(0.05))])
    rattle = filt(white(n_(0.06)), lo=3500, hi=9000) * env(0.06, 0.001, 0.012)
    for b in range(bars):
        for beat in (0, 2):
            put(hb, b * bar + beat * BEAT, 1.0)
        put(taiko(42, 0.55), b * bar)
        for i in range(8):
            put(rattle, b * bar + (i + 0.5) * BEAT / 2, 0.5 if i % 2 else 0.28, pan=-0.5)
    for i in range(16):
        put(taiko(110, 0.2 + 0.03 * i), 3 * bar + i * BEAT / 4, pan=0.4)
    st = np.stack([L[:n], R[:n]], axis=1)
    st[: n_(2.0)] += np.stack([L[n:], R[n:]], axis=1)
    return np.tanh(st / np.max(np.abs(st)) * 1.5) / np.tanh(1.5) * 0.9


# ---------------------------------------------------------------------------
# Phase 30: TITAN STOMP (the body rears up, slams, a ring runs out) and the elemental guard
# ---------------------------------------------------------------------------
def stomp_roar():
    # Phase 36: the whole body rears up: deep irregular chest roar that swells for 1.3 s (no hiss: it must not be
    # mistaken for a head's bite tell), with stone groaning under the hind legs.
    d = 1.7
    n = n_(d)
    t = np.linspace(0, 1, n)
    sw = np.where(t < 0.78, 0.15 + 0.85 * (t / 0.78) ** 1.5, 1 - 0.75 * ((t - 0.78) / 0.22))
    a = beast(d, 52, 72, sw, ((280, 420, 3, 0.9), (640, 900, 4, 0.5), (1500, 1900, 3, 0.15)), (24, 34), 0.5, seed=41)
    b = beast(d, 80, 108, sw, ((400, 560, 4, 0.9), (950, 1250, 4, 0.5)), (27, 38), 0.6, seed=42)
    groan = pk(filt(white(n), lo=70, hi=520) * (0.5 + 0.5 * lfo_noise(n, 14)) ** 2) * sw
    x = 0.9 * a + 0.75 * b + 0.35 * groan
    return fade(reverb(early(fade(drive(pk(x), 1.4), 0.05, 0.08)), 1.07, 0.26, 2600), 0.004, 0.6)


def stomp_slam():
    # both front feet hit the floor: a huge double sub impact (the feet land 40 ms apart), a stone crack, then debris
    # raining for a second in a big room.
    d = 1.6
    x = np.zeros(n_(d))
    place(x, thump(1.1, 96, 22, 0.34, 0.35), 0.0, 0.55)
    place(x, thump(0.9, 74, 20, 0.3, 0.2), 0.04, 0.4)
    place(x, filt(white(n_(0.5)), lo=40, hi=420) * env(0.5, 0.002, 0.11), 0.0, 1.0)
    place(x, filt(white(n_(0.6)), lo=300, hi=2600) * env(0.6, 0.001, 0.09), 0.0, 1.3)  # the audible body of the crash on small speakers
    place(x, filt(white(n_(0.08)), lo=1200, hi=7000) * env(0.08, 0.0004, 0.012), 0.0, 1.6)
    place(x, crackle(0.5, 380, 5200, 31) * env(0.5, 0.001, 0.1), 0.01, 1.5)
    place(x, crackle(1.3, 70, 3000, 32) * env(1.3, 0.12, 0.4), 0.18, 1.0)
    for i, at in enumerate((0.3, 0.47, 0.62, 0.85, 1.05)):
        place(x, thump(0.22, 150 + 30 * i, 70, 0.045, 0.6), at, 0.3 - 0.04 * i)
    return reverb(drive(pk(x), 2.4), 1.4, 0.28, 2200)


def stomp_wave():
    # the shockwave ring running over the floor (30 m at 9 m/s = 3.3 s): a low rolling rumble with grinding stone
    # that starts full and thins out as the ring spreads. No transient: the slam owns the first instant.
    d = 3.4
    n = n_(d)
    t = np.linspace(0, 1, n)
    roll = filt(white(n), lo=32, hi=150) * (0.55 + 0.45 * np.sin(ph(np.full(n, 11.0) * (1 + 0.25 * lfo_noise(n, 3)))))
    sub = np.sin(ph(glide(48, 30, d))) * (0.6 + 0.4 * lfo_noise(n, 6))
    grind = filt(white(n), lo=180, hi=1100) * (0.5 + 0.5 * lfo_noise(n, 26)) ** 2
    grit = crackle(d, 140, 3200, 33)
    e = np.minimum(1, t / 0.03) * (1 - t) ** 1.3
    x = (pk(roll) * 1.0 + sub * 0.7 + pk(grind) * 0.5 + grit * 0.25) * e
    return fade(drive(pk(x), 1.6), 0.03, 0.3)


def guard_block():
    # a slash stopped by another head's scales: a hard plated clang (inharmonic, short), a scrape of scale on steel and
    # a low knock of the neck taking it. Dry and metallic: neither the wet "it landed" hit nor the dead hit_dull.
    d = 0.5
    n = n_(d)
    clang = bell(d, 392, partials=((1, 1.0), (1.47, 0.85), (2.09, 0.7), (2.83, 0.5), (4.12, 0.35), (5.93, 0.2)), tau=0.16, inharm=0.013)
    clang += 0.5 * bell(d, 1175, partials=((1, 1.0), (1.71, 0.6), (2.6, 0.3)), tau=0.07)
    scrape = sweepfilt(white(n), 5200, 2200, 2.5, 6) * env(d, 0.004, 0.06) * (0.6 + 0.4 * lfo_noise(n, 90))
    x = clang + 0.55 * pk(scrape) + 0.9 * thump(d, 170, 60, 0.06, 0.7) + 0.8 * filt(white(n), lo=2000) * env(d, 0.0003, 0.005)
    return reverb(drive(pk(x), 1.9), 0.45, 0.16, 6000, tail=False)


# ---------------------------------------------------------------------------
# Phase 31: the heart rite (three seals), a refused strike, projectiles cut out of the air, the dawn of the finale.
# Generate ONLY these (never the whole set again: the other files are final):
#   ... audio_hydra.py heart_seal_1 heart_seal_2 heart_seal_3 heart_resist cut_fire cut_ice dawn
# ---------------------------------------------------------------------------
FS4, E5, D5, A5, D6 = 369.99, 659.25, 587.33, 880.0, 1174.66


def _heart_seal(k):
    # one seal of the rite locks on the heart. The three files climb the D major triad (D4, F#4, A4 + D5): each holds
    # the earlier notes quietly underneath, so the chord of the victory theme is complete on the third. A low
    # convulsion of the heart (faster each time), a glassy lock, a tone that rises INTO the note, a little steam.
    d = 2.1
    out = np.zeros(n_(d))
    notes = (D4, FS4, A4)
    gap = (0.24, 0.19, 0.15)[k]
    place(out, lubdub(gap, 62 + 9 * k), 0.0, 1.2)
    place(out, thump(0.6, 130 + 15 * k, 34, 0.2, 0.5), 0.0, 0.8)
    # the lock: a brittle crack and two glass partials
    place(out, filt(white(n_(0.04)), lo=1800) * env(0.04, 0.0003, 0.006), 0.02, 0.8)
    for i, f in enumerate((notes[k] * 8, notes[k] * 12)):
        place(out, bell(0.3, f, partials=((1, 1.0), (2.4, 0.4)), tau=0.06, inharm=0.01), 0.03 + 0.03 * i, 0.22)
    # the rising tone: glides up an octave into the note in 0.3 s, then the bell of that note rings
    f = notes[k]
    m = 0.3
    rise = (np.sin(ph(glide(f * 0.5, f, m, 0.6))) + 0.4 * np.sin(ph(glide(f, f * 2, m, 0.6)))) * np.linspace(0.1, 1, n_(m)) ** 1.5
    place(out, fade(rise, 0.01, 0.03), 0.03, 0.4)
    place(out, bell(1.7, f, partials=((1, 1.0), (2, 0.45), (3.01, 0.2), (4.02, 0.08)), tau=1.0), 0.3, 0.75)
    place(out, bell(1.5, f * 2, partials=((1, 1.0), (2, 0.3)), tau=0.7), 0.33, 0.28)
    place(out, choir_note(f * 2, 1.5), 0.35, 0.1 + 0.03 * k)
    for j in range(k):
        place(out, bell(1.6, notes[j], partials=((1, 1.0), (2, 0.35), (3.01, 0.12)), tau=0.9), 0.32, 0.3)
    place(out, bell(1.8, D2 * (1, 1, 2)[k], tau=1.3), 0.3, 0.45)
    if k == 2:
        place(out, bell(1.6, D5, partials=((1, 1.0), (2, 0.4), (3.01, 0.15)), tau=1.0), 0.42, 0.5)
    siz = sweepfilt(white(n_(0.8)), 6000, 1500, 2.5, 8) * env(0.8, 0.004, 0.22)
    place(out, siz, 0.05, 0.3)
    return reverb(pk(out), 1.8, 0.33, 4500)


def heart_seal_1():
    return _heart_seal(0)


def heart_seal_2():
    return _heart_seal(1)


def heart_seal_3():
    return _heart_seal(2)


def heart_resist():
    # a slash that does nothing to the heart: a dead, muffled knock on flesh and stone. No ring, nothing bright.
    d = 0.7
    n = n_(d)
    t = tt(d)
    knock = thump(d, 150, 62, 0.08, 0.15)
    clank = filt((np.sin(TAU * 196 * t) + 0.8 * np.sin(TAU * 294 * t) + 0.5 * np.sin(TAU * 233 * t)) * env(d, 0.002, 0.08), hi=900)
    # the part a small speaker can play: a short band of mid noise, like a fist on a wet drum
    puff = filt(white(n), lo=220, hi=1100) * env(d, 0.003, 0.05)
    x = 1.0 * knock + 1.0 * clank + 0.9 * puff
    place(x, lubdub(0.2, 58), 0.12, 0.3)
    return fade(filt(drive(pk(x), 1.5), hi=1800), 0.002, 0.1)


def _slice(d):
    # the blade going through something in the air: a very short high sweep and a thin steel ring
    out = np.zeros(n_(d))
    place(out, whoosh(0.1, 7000, 2200, 2.0, 0.25), 0.0, 1.0)
    place(out, bell(0.25, 2794.0, partials=((1, 1.0), (1.51, 0.5), (2.3, 0.3)), tau=0.05, inharm=0.004), 0.015, 0.4)
    place(out, filt(white(n_(0.03)), lo=2500) * env(0.03, 0.0003, 0.005), 0.01, 0.7)
    return out


def cut_fire():
    # a fire bomb cut out of the air: the slice, then the fire dies - a soft low "poof" and a sizzle that falls away.
    d = 0.75
    out = _slice(d)
    place(out, thump(0.3, 190, 70, 0.06, 0.1), 0.03, 0.7)
    fiz = sweepfilt(white(n_(0.6)), 5200, 800, 2.2, 8) * env(0.6, 0.006, 0.15)
    place(out, fiz, 0.04, 0.8)
    place(out, crackle(0.5, 260, 5200, 311) * env(0.5, 0.004, 0.14), 0.05, 0.45)
    return reverb(pk(out), 0.5, 0.15, 5000, tail=False)


def cut_ice():
    # an ice shard cut out of the air: the slice, then it breaks into a few glass splinters and a breath of cold air.
    d = 0.75
    out = _slice(d)
    r = np.random.default_rng(312)
    for i, f in enumerate((3136.0, 4186.0, 5274.0, 6272.0, 3729.0, 4699.0)):
        place(out, bell(0.3, f, partials=((1, 1.0), (2.76, 0.4)), tau=0.07, inharm=0.004), 0.03 + r.uniform(0, 0.2), 0.45 / (1 + 0.15 * i))
    hiss = pk(filt(white(n_(0.5)), lo=4500, hi=11000)) * env(0.5, 0.01, 0.13)
    place(out, hiss, 0.04, 0.4)
    place(out, thump(0.2, 320, 140, 0.03, 0.2), 0.03, 0.35)
    return reverb(pk(out), 0.6, 0.2, 9000, tail=False)


def dawn():
    # the night breaks over the sanctuary (the finale, under the victory theme, same key: D major). The storm wind
    # dies away, the air opens upwards, a warm chord rises very slowly, a few high bells, and at the end - quietly -
    # the first birds. No impact anywhere: it must feel like a held breath let go.
    d = 10.0
    n = n_(d)
    t = tt(d)
    out = np.zeros(n)
    wind = filt(white(n), lo=70, hi=520) * (0.6 + 0.4 * lfo_noise(n, 1.2)) * np.exp(-t / 1.6)
    out += pk(wind) * 0.5
    air = pk(sweepfilt(white(n), 350, 6500, 1.4, 10, 0.8)) * np.sin(np.pi * np.clip(t / 7.5, 0, 1)) ** 2
    out += air * 0.22
    pad = np.zeros(n)
    for f, g in ((D3, 0.5), (A3, 0.42), (D4, 0.4), (FS4, 0.34), (A4, 0.28), (E5, 0.16)):
        place(pad, pad_note(f, d, 2200), 0.0, g)
    for f, g in ((D5, 0.1), (A5, 0.07)):
        place(pad, choir_note(f, d), 0.0, g)
    pad *= np.minimum(1, t / 4.2) ** 1.6 * np.minimum(1, (d - t) / 3.0) ** 1.2
    out += pk(pad) * 0.75
    for at, f, g in ((2.4, 880.0, 0.14), (3.3, D6, 0.13), (4.1, 1479.98, 0.11), (4.9, 1318.51, 0.1), (5.8, 1760.0, 0.08), (6.6, D6, 0.07)):
        place(out, bell(2.2, f, partials=((1, 1.0), (2, 0.3), (3, 0.1)), tau=0.9), at, g)
    # first birds: short rising chirps with a quick warble, very quiet, only in the second half
    r = np.random.default_rng(313)
    for at, f0 in ((5.6, 2900.0), (5.78, 3300.0), (6.9, 3600.0), (7.05, 3100.0), (7.2, 3900.0), (8.3, 3000.0), (8.46, 3500.0)):
        m = r.uniform(0.07, 0.11)
        tc = tt(m)
        chirp = np.sin(ph(glide(f0, f0 * r.uniform(1.25, 1.5), m, 0.8) * (1 + 0.04 * np.sin(TAU * 38 * tc)))) * np.hanning(len(tc))
        place(out, chirp, at, 0.05)
    return reverb(pk(out), 2.6, 0.38, 6000)


SFX = [slash_none, slash_fire, slash_ice, slash_lightning, hit_confirm, hit_heavy, neck_hit, head_hit, sever, head_thud,
       stump_writhe, regen_warn, split_grow, split_roar, seal, resist, orb_spawn, absorb_loop, absorb_done, deny, fire_breath,
       fire_bomb, fire_explode, ice_breath, ice_shard, ice_shatter, bolt_charge, bolt_fire, sky_warn, sky_strike, bite_windup,
       bite_snap, tail_windup, tail_whoosh, body_step, hydra_roar, hydra_hurt, danger, overload, heart_expose, heart_beat,
       heart_burst, player_hurt, player_down, respawn, ui_click, victory, defeat,
       windup_none, windup_fire, windup_ice, windup_lightning, hit_dull, interrupt, body_walk,
       roar_fire, roar_ice, roar_lightning, awaken, first_split, release,
       stomp_roar, stomp_slam, stomp_wave, guard_block,
       heart_seal_1, heart_seal_2, heart_seal_3, heart_resist, cut_fire, cut_ice, dawn]
MUSIC = [music_low, music_mid, music_high, music_danger]
NO_FADE = {"absorb_loop"}
PUNCH = {"sever", "seal", "split_grow", "split_roar", "heart_burst", "ice_shatter", "bolt_fire", "first_split", "stomp_slam"}

# ---------------------------------------------------------------------------
# Loudness pass (Phase 26). Peak normalisation alone made thin sounds quiet and dense ones loud, so every file is now
# levelled by its PERCEIVED short-term loudness: the loudest 200 ms window of a roughly K-weighted copy (low end rolled
# off, presence lifted). Each file belongs to a tier = target loudness (dBFS) + a peak ceiling. The three big moments
# sit on top, combat feedback in the middle, tells / loops / UI below, music lowest (the scene plays it at 0.22-0.4).
# ---------------------------------------------------------------------------
TIERS = {
    # tier: (target short-term loudness dBFS, peak ceiling)
    "top": (-6.5, 0.97),
    "strong": (-9.5, 0.93),
    "normal": (-12.5, 0.85),
    "soft": (-16.0, 0.7),
    "bed": (-20.0, 0.5),
    "music": (-15.5, 0.9),
}
TIER_OF = {
    "top": ["sever", "split_grow", "split_roar", "seal", "heart_burst", "overload", "first_split", "stomp_slam"],
    "strong": ["head_thud", "hit_heavy", "bite_snap", "tail_whoosh", "fire_explode", "sky_strike", "bolt_fire", "ice_shatter",
               "hydra_roar", "danger", "heart_expose", "victory", "defeat", "player_down", "interrupt",
               "roar_fire", "roar_ice", "roar_lightning", "awaken", "release", "stomp_roar", "guard_block",
               "heart_seal_1", "heart_seal_2", "heart_seal_3"],
    "normal": ["slash_none", "slash_fire", "slash_ice", "slash_lightning", "hit_confirm", "neck_hit", "head_hit", "resist",
               "absorb_done", "fire_bomb", "ice_shard", "hydra_hurt", "player_hurt", "respawn", "regen_warn", "orb_spawn",
               "bite_windup", "tail_windup", "body_step", "bolt_charge", "sky_warn", "body_walk", "stomp_wave",
               "heart_resist", "cut_fire", "cut_ice", "dawn"],
    # the stance wind-ups play on EVERY slash and the dull clank means "no effect": both stay under the slash itself
    "soft": ["stump_writhe", "deny", "heart_beat", "fire_breath", "ice_breath", "ui_click",
             "windup_none", "windup_fire", "windup_ice", "windup_lightning", "hit_dull"],
    "bed": ["absorb_loop"],
    "music": ["music_low", "music_mid", "music_high", "music_danger"],
}
TIER = {name: tier for tier, names in TIER_OF.items() for name in names}


def loudness_db(x):
    """short-term loudness of a mono or stereo buffer: max 200 ms RMS of a K-ish weighted copy, in dBFS"""
    m = x if x.ndim == 1 else x.mean(axis=1)
    w = filt(m, lo=90, order=1)
    w = w + 0.55 * filt(m, lo=1800, order=1)  # presence shelf (about +4 dB above 2 kHz)
    win = min(len(w), n_(0.2))
    c = np.concatenate([[0.0], np.cumsum(w ** 2)])
    ms = (c[win:] - c[:-win]) / win
    return 10 * np.log10(max(float(np.max(ms)), 1e-12))


BANDS = ((0, 120), (120, 500), (500, 2000), (2000, 6000), (6000, 22050))


def analyse(x):
    """what a listener would notice, as numbers: spectral centroid (Hz), energy share (%) of sub / low / mid / high /
    air, seconds until the loudest instant, crest factor (dB)"""
    m = x if x.ndim == 1 else x.mean(axis=1)
    X = np.abs(np.fft.rfft(m)) ** 2
    f = np.fft.rfftfreq(len(m), 1 / SR)
    tot = float(X.sum()) or 1.0
    cen = float((X * f).sum() / tot)
    pct = [100 * float(X[(f >= a) & (f < b)].sum()) / tot for a, b in BANDS]
    rms = float(np.sqrt(np.mean(m ** 2))) or 1e-9
    crest = 20 * np.log10((float(np.max(np.abs(m))) or 1e-9) / rms)
    return cen, pct, int(np.argmax(np.abs(m))) / SR, crest


def level(name, x):
    target, ceiling = TIERS[TIER.get(name, "normal")]
    g = 10 ** ((target - loudness_db(x)) / 20)
    peak = float(np.max(np.abs(x))) or 1.0
    if g * peak > ceiling:
        # peaky sound: soft-limit up to 4 dB over the ceiling, then give up the rest of the gain
        over = min(g * peak / ceiling, 1.6)
        y = np.tanh(x / peak * over * 1.2) / np.tanh(over * 1.2) * ceiling
        g2 = 10 ** ((target - loudness_db(y)) / 20)
        return y * min(1.0, g2)
    return x * g


# a spike that stood alone above its body: soft-limited once more, so the headroom below costs no loudness
DENSE = {"stomp_slam": 2.2, "sky_strike": 3.0}
# Phase 36: files whose mp3 decoded above 0 dBFS (encoder overshoot of a hard transient): extra headroom before encoding
HEADROOM = {"heart_burst": 0.86, "split_roar": 0.95, "stomp_slam": 0.77, "sky_strike": 0.84}


def write_wav(path, x):
    ch = 1 if x.ndim == 1 else x.shape[1]
    pcm = (np.clip(x, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(ch)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def encode(wav, mp3, kbps, ch):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-map_metadata", "-1", "-codec:a", "libmp3lame",
                    "-b:a", "%dk" % kbps, "-ar", str(SR), "-ac", str(ch), "-id3v2_version", "0", str(mp3)], check=True)


def main():
    args = sys.argv[1:]
    todo = []
    for f in SFX:
        if not args or "sfx" in args or f.__name__ in args:
            todo.append((f, "sfx"))
    for f in MUSIC:
        if not args or "music" in args or f.__name__ in args:
            todo.append((f, "music"))
    OUT.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp())
    for f, kind in todo:
        name = f.__name__
        x = np.asarray(f(), dtype=float)
        x = np.nan_to_num(x)
        before = loudness_db(pk(x, 0.9))
        if kind == "sfx":
            x = pk(filt(np.pad(x, 8192), lo=24, order=3)[8192:-8192])  # Phase 36: no DC (a plain mean shift left a DC floor under every long tail)
            if name in PUNCH:
                x = np.tanh(x * 2.2) / np.tanh(2.2)  # the big moments: denser
            if name in DENSE:
                x = np.tanh(x * DENSE[name]) / np.tanh(DENSE[name])
            x = pk(x)
        x = level(name, x) * HEADROOM.get(name, 1.0)
        if kind == "sfx" and name not in NO_FADE:
            # wind-ups end at their loudest (the slash sound takes over there): only a click-guard at the end
            x = fade(x, 0.002, 0.006 if name.startswith("windup_") else 0.03)
        wav = tmp / (name + ".wav")
        write_wav(wav, x)
        mp3 = OUT / (name + ".mp3")
        encode(wav, mp3, 112 if kind == "music" else 80, 2 if kind == "music" else 1)
        print("%-16s %-6s %5.2f s  loud %6.1f dB (peak-normalised it was %6.1f)  peak %4.2f  %7d bytes" % (
            name, TIER.get(name, "normal"), len(x) / SR, loudness_db(x), before, float(np.max(np.abs(x))), mp3.stat().st_size))
        cen, pct, at, crest = analyse(x)
        print("    centroid %5.0f Hz  sub/low/mid/high/air %2.0f %2.0f %2.0f %2.0f %2.0f %%  loudest at %4.2f s  crest %4.1f dB" % (
            cen, pct[0], pct[1], pct[2], pct[3], pct[4], at, crest))
    files = list(OUT.glob("*.mp3"))
    print("files: %d  total %.2f MB" % (len(files), sum(p.stat().st_size for p in files) / 1e6))


if __name__ == "__main__":
    main()
