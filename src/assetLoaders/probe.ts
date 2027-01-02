import { loadAudio } from "./AudioAssetLoaderSrc"
import { loadImage } from "./ImageAssetLoaderSrc"

// Decides by decoding with the loaders' own functions. `File.type` is only a guess from the extension, and
// says nothing about whether this browser can play the format.
export type Loadable = "image" | "audio"

// `loadAudio` settles only on `canplaythrough` or `error`, and mobile Safari may fire neither before
// playback. The limit is not in `loadAudio` itself because there a slow answer is just a slow network.
export const AUDIO_ANSWER_MS = 10_000

export const loadableAs = async (file: Blob, audioAnswerMs = AUDIO_ANSWER_MS): Promise<Loadable | null> => {
  const url = URL.createObjectURL(file)
  try {
    const [image, audio] = await Promise.allSettled([loadImage(url), within(loadAudio(url), audioAnswerMs)])
    return image.status === "fulfilled" ? "image" : audio.status === "fulfilled" ? "audio" : null
  } finally {
    URL.revokeObjectURL(url)
  }
}

const within = <T>(answer: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer in ${ms}ms`)), ms)
    answer.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
