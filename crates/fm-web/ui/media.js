// Video and sound in the browser. The desktop app hands these to FFmpeg; here
// Mediabunny reads and writes the files and the browser's own encoders
// (WebCodecs) do the work, so it is quick and nothing is uploaded. Bundled by
// build.sh, and fetched only when a video or sound file is picked.
import * as mb from "mediabunny";

const FORMATS = {
  mp4: () => new mb.Mp4OutputFormat(),
  mov: () => new mb.MovOutputFormat(),
  webm: () => new mb.WebMOutputFormat(),
  mkv: () => new mb.MkvOutputFormat(),
  mp3: () => new mb.Mp3OutputFormat(),
  m4a: () => new mb.Mp4OutputFormat(),
  aac: () => new mb.AdtsOutputFormat(),
  wav: () => new mb.WavOutputFormat(),
  ogg: () => new mb.OggOutputFormat(),
  flac: () => new mb.FlacOutputFormat(),
};
const SOUND = ["mp3", "m4a", "aac", "wav", "ogg", "flac"];

// Encoders the browser may lack, fetched when a file needs them.
const added = {};
async function addEncoder(codec) {
  if (added[codec] || (await mb.canEncodeAudio(codec))) return;
  added[codec] = true;
  if (codec === "mp3") (await import("@mediabunny/mp3-encoder")).registerMp3Encoder();
  if (codec === "aac") (await import("@mediabunny/aac-encoder")).registerAacEncoder();
  if (codec === "flac") (await import("@mediabunny/flac-encoder")).registerFlacEncoder();
}
const SOUND_CODEC = { mp4: "aac", mov: "aac", m4a: "aac", aac: "aac", mp3: "mp3", flac: "flac" };

/// Converts `file` to `target`. `again`: encode even when copying would do,
/// at `quality` (0 to 1). `trim`: { start, end } in seconds.
export async function convert(file, target, { quality, again = false, trim, mute = false, onProgress, signal } = {}) {
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  const soundOnly = SOUND.includes(target);
  try {
    const [video, sound] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
    if (soundOnly && !sound) throw new Error("This video has no sound to save.");
    if (!video && !soundOnly) throw new Error("There is no picture in this file, only sound.");
    if (sound && !mute && SOUND_CODEC[target]) await addEncoder(SOUND_CODEC[target]);
    if (trim) {
      const length = await input.computeDuration();
      if (trim.start >= length) throw new Error(`The video is only ${clock(length)} long. Pick an earlier start.`);
      trim = { start: trim.start, end: Math.min(trim.end, length) };
    }

    const output = new mb.Output({ format: FORMATS[target](), target: new mb.BufferTarget() });
    const level = quality == null ? undefined : new mb.Quality(quality);
    const conversion = await mb.Conversion.init({
      input,
      output,
      tracks: "primary",
      trim,
      video: soundOnly ? { discard: true } : { quality: level, forceTranscode: again },
      audio: mute ? { discard: true } : {},
      showWarnings: false,
    });
    const lost = conversion.discardedTracks.filter((t) => t.reason !== "discarded_by_user").map((t) => t.track.type);
    if (!conversion.isValid || (!soundOnly && lost.includes("video"))) {
      throw new Error(`This browser can't make ${target.toUpperCase()} from this file. A newer Chrome, Edge or Safari might, and the app can.`);
    }
    conversion.onProgress = onProgress;
    signal?.addEventListener("abort", () => conversion.cancel());
    signal?.throwIfAborted();
    await conversion.execute();
    return {
      blob: new Blob([output.target.buffer], { type: output.format.mimeType }),
      note: !soundOnly && lost.includes("audio") ? "This browser couldn't keep the sound, so the new file is silent." : null,
    };
  } catch (error) {
    if (error instanceof mb.UnsupportedInputFormatError) throw new Error("This browser can't read this kind of file. The app can.");
    throw error;
  } finally {
    input.dispose();
  }
}

const clock = (s) => (s < 60 ? `${Math.floor(s * 10) / 10} seconds` : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`);
