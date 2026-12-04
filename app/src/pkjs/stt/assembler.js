'use strict';

var protocol = require('../core/protocol');

var MIN_AUDIO_MS = 80;
var MAX_DROP_RATIO = 0.15;
var TAIL_FADE_MS = 10; // Gentle 10 ms linear fade-out (80 samples @ 8 kHz); zero samples ever dropped

function writeAscii(view, offset, str) {
    for (var i = 0; i < str.length; i++) {
        view[offset + i] = str.charCodeAt(i);
    }
}

function writeU32LE(view, offset, val) {
    view[offset] = val & 0xFF;
    view[offset + 1] = (val >> 8) & 0xFF;
    view[offset + 2] = (val >> 16) & 0xFF;
    view[offset + 3] = (val >> 24) & 0xFF;
}

function writeU16LE(view, offset, val) {
    view[offset] = val & 0xFF;
    view[offset + 1] = (val >> 8) & 0xFF;
}

/**
 * Applies a non-destructive linear fade-out across the final `fadeMs` (default 10 ms)
 * of the ordered Int16Array chunks in-place (on shallow copies so caller chunks stay clean).
 * Never drops a single sample; tapers smoothly to 0 to eliminate end-of-stream truncation pops.
 */
function applyTailFadeOut(int16Chunks, sampleRate, fadeMs) {
    var totalSamples = 0;
    for (var i = 0; i < int16Chunks.length; i++) {
        totalSamples += int16Chunks[i].length;
    }
    var fadeSamples = Math.min(totalSamples, Math.round((sampleRate * fadeMs) / 1000));
    if (fadeSamples <= 1) {
        return int16Chunks;
    }
    var fadeStart = totalSamples - fadeSamples;
    var out = [];
    var globalPos = 0;
    for (var c = 0; c < int16Chunks.length; c++) {
        var src = int16Chunks[c];
        var chunkEnd = globalPos + src.length;
        if (chunkEnd <= fadeStart) {
            out.push(src);
        } else {
            var copy = new Int16Array(src);
            var localStart = Math.max(0, fadeStart - globalPos);
            for (var s = localStart; s < copy.length; s++) {
                var idxInFade = (globalPos + s) - fadeStart; // 0 .. fadeSamples-1
                var gain = (fadeSamples - 1 - idxInFade) / (fadeSamples - 1);
                copy[s] = Math.round(copy[s] * gain);
            }
            out.push(copy);
        }
        globalPos = chunkEnd;
    }
    return out;
}

/**
 * Encodes an array of Int16Array chunks into a standard 16-bit mono PCM WAV.
 * Zero destructive trimming, zero aggressive AGC ("do no harm").
 */
function encodeWav(int16Chunks, sampleRate) {
    var totalSamples = 0;
    for (var i = 0; i < int16Chunks.length; i++) {
        totalSamples += int16Chunks[i].length;
    }
    var dataBytes = totalSamples * 2;
    var wav = new Uint8Array(44 + dataBytes);
    writeAscii(wav, 0, 'RIFF');
    writeU32LE(wav, 4, 36 + dataBytes);
    writeAscii(wav, 8, 'WAVE');
    writeAscii(wav, 12, 'fmt ');
    writeU32LE(wav, 16, 16);
    writeU16LE(wav, 20, 1); // PCM
    writeU16LE(wav, 22, 1); // mono
    writeU32LE(wav, 24, sampleRate);
    writeU32LE(wav, 28, sampleRate * 2);
    writeU16LE(wav, 32, 2);
    writeU16LE(wav, 34, 16);
    writeAscii(wav, 36, 'data');
    writeU32LE(wav, 40, dataBytes);

    var pos = 44;
    for (var c = 0; c < int16Chunks.length; c++) {
        var chunk = int16Chunks[c];
        for (var s = 0; s < chunk.length; s++) {
            var v = chunk[s];
            var u = v < 0 ? (v + 0x10000) : v;
            wav[pos++] = u & 0xFF;
            wav[pos++] = (u >> 8) & 0xFF;
        }
    }
    return wav;
}

function createAssembler(roundId, codecTag, startedAtMs) {
    var sampleRate = 8000;
    var samplesPerFullChunk = (codecTag === protocol.VOICE_CODEC.ULAW_8K) ? 320 : 640;
    var bySeq = {};
    var maxSeq = -1;
    var rxCount = 0;
    var crcErrors = 0;
    var dupes = 0;

    return {
        roundId: roundId,
        codecTag: codecTag,
        sampleRate: sampleRate,
        startedAtMs: startedAtMs || Date.now(),

        addDecoded: function(pkt) {
            if (!pkt) return;
            if (!pkt.crcOk) {
                crcErrors++;
                return;
            }
            if (Object.prototype.hasOwnProperty.call(bySeq, pkt.seq)) {
                dupes++;
                return;
            }
            bySeq[pkt.seq] = pkt.samples;
            rxCount++;
            if (pkt.seq > maxSeq) {
                maxSeq = pkt.seq;
            }
        },

        receivedCount: function() {
            return rxCount;
        },

        /**
         * Assembles ordered PCM chunks. Any missing seq slot is filled with exact
         * zero silence (never stitched out of time) and recorded in missingSeqs.
         */
        finalize: function(expectedChunks, watchDropped, endedAtMs) {
            var wallMs = Math.max(0, (endedAtMs || Date.now()) - this.startedAtMs);
            var totalSlots = maxSeq >= 0 ? (maxSeq + 1) : 0;
            if (typeof expectedChunks === 'number' && expectedChunks > totalSlots) {
                totalSlots = expectedChunks;
            }

            var ordered = [];
            var missingSeqs = [];
            var totalSamples = 0;
            var peak = 0;
            var clippedSamples = 0;
            var sumSq = 0;
            var chunkRmsDb = [];

            for (var seq = 0; seq < totalSlots; seq++) {
                var samples = bySeq[seq];
                if (!samples) {
                    missingSeqs.push(seq);
                    samples = new Int16Array(samplesPerFullChunk);
                }
                ordered.push(samples);
                var cSumSq = 0;
                for (var i = 0; i < samples.length; i++) {
                    var v = samples[i];
                    var mag = v < 0 ? -v : v;
                    if (mag > peak) peak = mag;
                    if (mag >= 32760) clippedSamples++;
                    cSumSq += v * v;
                }
                sumSq += cSumSq;
                totalSamples += samples.length;
                if (samples.length > 0 && cSumSq > 0) {
                    var cRms = Math.sqrt(cSumSq / samples.length) / 32768.0;
                    chunkRmsDb.push(20 * Math.log(cRms) / Math.LN10);
                }
            }

            var wavMs = Math.round((totalSamples / sampleRate) * 1000);
            var rmsDb = (totalSamples > 0 && sumSq > 0)
                ? Number((20 * Math.log(Math.sqrt(sumSq / totalSamples) / 32768.0) / Math.LN10).toFixed(1))
                : -96.0;
            var snrDb = 0;
            var speechPct = 0;
            if (chunkRmsDb.length >= 1) {
                var sorted = chunkRmsDb.slice().sort(function(a, b) { return a - b; });
                var floorDb = sorted[Math.floor(sorted.length * 0.15)];
                var ceilDb = sorted[sorted.length - 1];
                if (chunkRmsDb.length >= 2) {
                    snrDb = Number(Math.max(0, ceilDb - floorDb).toFixed(1));
                }
                var speechThresh = Math.max(-42.0, floorDb + 6.0);
                var activeChunks = 0;
                for (var ci = 0; ci < chunkRmsDb.length; ci++) {
                    if (chunkRmsDb[ci] >= speechThresh) activeChunks++;
                }
                speechPct = Math.round((activeChunks * 100) / Math.max(1, totalSlots));
            }

            var totalMissing = missingSeqs.length + (watchDropped || 0);
            var dropRatio = totalSlots > 0 ? (missingSeqs.length / totalSlots) : 0;
            var faded = applyTailFadeOut(ordered, sampleRate, TAIL_FADE_MS);
            var wavBytes = encodeWav(faded, sampleRate);

            var meta = {
                round: roundId,
                ts: new Date(endedAtMs || Date.now()).toISOString(),
                codec: codecTag === protocol.VOICE_CODEC.ULAW_8K ? 'ulaw-8k' : 'ima-adpcm-8k',
                sampleRate: sampleRate,
                wallMs: wallMs,
                wavMs: wavMs,
                ratio: wallMs > 0 ? Number((wavMs / wallMs).toFixed(2)) : 0,
                rxChunks: rxCount,
                expectedChunks: totalSlots,
                watchDropped: watchDropped || 0,
                missingSeqs: missingSeqs,
                crcErrors: crcErrors,
                dupes: dupes,
                totalSamples: totalSamples,
                rmsDb: rmsDb,
                peak: peak,
                clippedSamples: clippedSamples,
                snrDb: snrDb,
                speechPct: speechPct
            };

            var rejectReason = null;
            if (rxCount === 0 || wavMs < MIN_AUDIO_MS) {
                rejectReason = 'too_short';
            } else if (dropRatio > MAX_DROP_RATIO || (watchDropped || 0) > 0) {
                rejectReason = 'ble_drop';
            }

            return {
                wavBytes: wavBytes,
                meta: meta,
                rejectReason: rejectReason,
                totalMissing: totalMissing
            };
        }
    };
}

exports.MIN_AUDIO_MS = MIN_AUDIO_MS;
exports.MAX_DROP_RATIO = MAX_DROP_RATIO;
exports.TAIL_FADE_MS = TAIL_FADE_MS;
exports.applyTailFadeOut = applyTailFadeOut;
exports.encodeWav = encodeWav;
exports.createAssembler = createAssembler;
