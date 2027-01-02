// <a download> rather than showSaveFilePicker(), which only Chromium has.
export const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.click()
  // On the next task, because revoking in the same turn as the click can cancel the download.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
